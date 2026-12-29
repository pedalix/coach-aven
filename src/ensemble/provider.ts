import { readFileSync } from 'node:fs';
import { BRAIN_CONTRACT, projectNotes } from '../prompt.js';
import { ClaudeSession, type TurnResult } from '../claudeSession.js';
import { CodexSession } from '../codexSession.js';
import { codexAuthFile, codexLoginHint, resolveCodexCredit } from '../codex.js';
import { renewCodexLogin } from '../codexlogin.js';
import type { Config } from '../config.js';
import { createDriver } from '../driver.js';
import { gitIdentityOf } from '../github.js';
import type { HostServerRoute } from '../hosttools.js';
import { UsageLog } from '../metering.js';
import { seedClaudeAuth } from '../project.js';
import type { ProjectConfig } from '../projects.js';
import type { Store } from '../state.js';
import { codexSessionModel, sessionModel, withSandboxLock } from '../tasks.js';
import type { TurnEngine } from '../turn.js';
import type { Member, Run } from './model.js';
import { historicalSpend, type Spend } from './spend.js';
import { instructions } from './tools.js';
import { account, checkCommand, exchange, home, prepare } from './workspace.js';
import { openJournal, type MemberSession } from './journal.js';

export interface Provider {
  acquire: NonNullable<TurnEngine['background']>;
  open(p: ProjectConfig, r: Run, m: Member, tools: HostServerRoute, adopt: boolean): Promise<MemberSession>;
  check(p: ProjectConfig, name: string, admit: () => boolean): Promise<number | undefined>;
  record?(r: Run, m: Member, id: string, since: number, result: TurnResult): void;
  historySpend?(r: Run): Spend;
}

// Reuse the native transports, credentials, usage accounting and capacity gates. The ordinary
// project bootstrap would seed repository and gateway credentials. It must never run here.
export function providers(cfg: Config, store: Store, engine: TurnEngine): Provider {
  const meter = new UsageLog();
  const cached = new Map<string, { seq: number; spend: Spend }>();
  async function sandbox(p: ProjectConfig) {
    const driver = createDriver(cfg, 'ssh-docker');
    const project = store.upsertProject(p.slug, p.repos[0], cfg.sandbox.namePrefix);
    await driver.ensureImage(p.sandbox?.image);
    return driver.ensureSandbox(project.sandboxName, p.slug, p.sandbox);
  }
  return {
    acquire: (slug, signal, work) => engine.background!(slug, signal, work),
    historySpend(r) {
      const previous = cached.get(r.id);
      if (previous?.seq === r.seq) return previous.spend;
      const until = r.ended ?? Date.now();
      const spend = historicalSpend(r, meter.read(Math.max(0, until - r.created), until), codexSessionModel(cfg, store, r.slug).model);
      if (cached.size >= 32) cached.clear();
      cached.set(r.id, { seq: r.seq, spend });
      return spend;
    },
    async open(p, r, m, tools, adopt) {
      const review = m.flight?.review;
      const memberUser = account(r.id, r.version, review ? 'review/' + m.flight!.id : m.name);
      const memberGroup = !review && !m.independentOf && r.autoReview ? exchange(r.id, r.version) : undefined;
      const box = await withSandboxLock(p.slug, async () => {
        const h = await sandbox(p);
        await h.exec(prepare(memberUser, r.revision, memberGroup), { timeout: 120, check: true });
        if (m.agent === 'claude') await seedClaudeAuth(h, cfg.credit);
        return h;
      });
      const auth = codexAuthFile(process.env, process.env.HOME);
      const { journal, resumePath, dir, learns } = await openJournal(box, memberUser, r, m, adopt);
      const make = (attach?: Member['attach']): MemberSession => {
        const common = {
          cwd: home(memberUser) + '/work',
          memberUser,
          memberGroup,
          systemPrompt:
            instructions(p, m) +
            (learns
              ? '\n\n' +
                projectNotes(dir) +
                '\n' +
                BRAIN_CONTRACT +
                ' The notes directory is allowed for project learning. Finish any notes before the terminal ensemble tool. Operator decisions remain separate.'
              : ''),
          hostServers: [tools],
          identity: gitIdentityOf(cfg),
          resumeSessionId: m.session,
          attach,
        };
        return m.agent === 'claude'
          ? new ClaudeSession(box, { ...common, ...sessionModel(cfg, store, p.slug), credit: cfg.credit.kind, ledger: true })
          : new CodexSession(box, {
              ...common,
              resumePath,
              ...codexSessionModel(cfg, store, p.slug),
              credit: () => resolveCodexCredit(process.env, process.env.HOME, (file) => readFileSync(file, 'utf8')),
              renew: () => renewCodexLogin(auth),
              loginHint: codexLoginHint(auth),
            });
      };
      if (adopt && !m.attach) throw Error('Missing turn coordinates.');
      if (m.attach) {
        const s = make(m.attach);
        try {
          await s.open();
          s.journal = journal;
          return s;
        } catch {
          // A lost connection to a possibly live task is never permission to start it again.
          if (adopt) throw Error('Unable to verify pending turn.');
          await box.deleteSession(m.attach.sessionKey);
        }
      }
      const s = make();
      try {
        await s.open();
        s.journal = journal;
        return s;
      } catch (e) {
        await s.close().catch(() => {});
        throw e;
      }
    },
    async check(p, name, admit) {
      const box = await withSandboxLock(p.slug, () => sandbox(p));
      // The marker separates an actual script exit from an SSH/Docker transport failure.
      // No timeout: an authorised external service may finish even if the caller disconnects.
      const cmd = checkCommand(p.ensemble!.revision, name);
      if (!admit()) return;
      const result = await box.exec('(\n' + cmd + '\n)\ncode=$?\nprintf "checked=%s\\n" "$code"', { timeout: 0 });
      const exit = /^checked=(\d+)$/.exec(result.result.trim());
      return result.exitCode === 0 && exit ? Number(exit[1]) : undefined;
    },
    record(r, m, id, since, result) {
      meter.record({
        at: new Date().toISOString(),
        key: 'ensemble:' + r.id + ':' + m.name,
        turnId: id,
        slug: r.slug,
        kind: 'background',
        status: result.status === 'canceled' ? 'canceled' : result.status === 'ok' && !result.isError ? 'ok' : 'error',
        elapsedMs: Date.now() - since,
        usage: result.usage,
      });
    },
  };
}
