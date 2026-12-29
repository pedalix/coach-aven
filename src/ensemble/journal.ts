import type { AgentSession } from '../agent.js';
import { brainAfterTurn } from '../brain/store.js';
import { INDEX_FILE } from '../brain/index.js';
import { memoryExcerpt } from '../brain/primer.js';
import { mergeTopics, projectCopy, type Notes } from '../brain/shared.js';
import { mirrorCodexTranscript, restoreCodexTranscript } from '../codexjournal.js';
import type { SandboxHandle } from '../driver.js';
import { log } from '../log.js';
import { memoryRepoDir, memorySnapshot, updateTopics } from '../memjournal.js';
import { memoryDir } from '../memory.js';
import { hostTranscriptPath, isSessionId, mirrorTranscript, pruneTranscripts, restoreTranscript, sandboxTranscriptPath } from '../sessionjournal.js';
import { memberIO } from './journalio.js';
import type { Member, Run } from './model.js';
import { home } from './workspace.js';

export interface PreparedMemory {
  base?: Notes;
  prefix?: string;
  skipped?: number;
  failed?: boolean;
}
export interface MemberJournal {
  prepare(): Promise<PreparedMemory>;
  finish(session: AgentSession, turn: string, success: boolean, base?: Notes): Promise<string[]>;
}
export type MemberSession = AgentSession & { journal?: MemberJournal };

// A team project has one owner. A reassigned slug must not expose the previous
// operator's data. The same key scopes the existing session, Git and Brain stores.
export const journalKey = (r: Pick<Run, 'slug' | 'owner'>) => r.slug + '__' + r.owner;

export async function openJournal(box: SandboxHandle, user: string, r: Run, m: Member, adopt: boolean) {
  const key = journalKey(r);
  const repo = memoryRepoDir(key);
  const io = memberIO(box, user);
  const root = home(user);
  const dir = memoryDir(root + '/work', root);
  const claudePath = (id: string) => sandboxTranscriptPath(root + '/work', id, root);
  const learns = !m.independentOf && !m.flight?.review;
  const codex = m.agent === 'codex';
  const warn = (part: string) => log.warn(`ensemble: ${r.slug} ${m.name} ${part} unavailable`);
  let resumePath: string | undefined;
  if (!adopt && m.session && isSessionId(m.session)) {
    const id = m.session;
    try {
      if (codex) resumePath = await restoreCodexTranscript(io, key, id, root);
      else {
        const path = claudePath(id);
        if ((await io.exec('test ! -e ' + path + ' && test ! -L ' + path)).exitCode === 0)
          await restoreTranscript(io, hostTranscriptPath(key, id), path);
      }
    } catch {
      warn('native restore');
    }
  }

  async function seed(): Promise<PreparedMemory> {
    if (!learns) return {};
    try {
      const { files, hashes, skipped } = projectCopy(await memorySnapshot(repo));
      await io.seed(dir, files);
      return { base: hashes, prefix: memoryExcerpt(files[INDEX_FILE]), skipped };
    } catch {
      warn('Brain seed');
      return { failed: true };
    }
  }
  // Claude may consult its index at open. Do not write to an adopted turn's
  // working copy. Recovery uses its original hashes from the holder's ledger.
  let initial = adopt ? undefined : await seed();
  const journal: MemberJournal = {
    async prepare() {
      const prepared = initial;
      initial = undefined;
      return prepared ?? seed();
    },
    async finish(session, turn, success, base) {
      const notices: string[] = [];
      const id = session.sessionId();
      if (id && isSessionId(id)) {
        try {
          const outcome = codex
            ? await mirrorCodexTranscript(io.exec, key, id, root)
            : await mirrorTranscript(io.exec, hostTranscriptPath(key, id), claudePath(id));
          if (outcome === 'too-big' || (success && outcome === 'absent')) notices.push('Native session backup incomplete.');
          await pruneTranscripts(key, new Date());
        } catch {
          warn('session backup');
          notices.push('Native session backup failed.');
        }
      }
      if (!learns || !success || !base) return notices;
      const used = new Set(session.memoryReads());
      const result = await brainAfterTurn(
        {
          async mirrorMemory(message) {
            const delta = await io.delta(dir, base);
            return updateTopics(
              repo,
              message + ' · ' + m.name + ' (' + m.agent + ') · ' + r.id + ' v' + r.version + ' · ' + r.revision,
              (current) => {
                const { edits, conflicts, skipped } = mergeTopics(current, base, delta.files);
                if (conflicts.length) notices.push('Concurrent changes saved separately. Compare the linked versions in Brain.');
                if (skipped + delta.skipped) notices.push('Some notes exceeded the limits or failed the privacy check.');
                for (const name of Object.keys(edits)) used.add(name);
                return edits;
              },
            );
          },
          memoryReads: () => [...used],
        },
        key,
        { key: 'ensemble:' + r.id + ':' + m.name, turnId: turn, by: 'agent', question: '', answer: '', logAnswer: false },
      );
      if (!result) notices.push('Brain update failed.');
      else {
        const count = result.changed.filter((name) => name !== INDEX_FILE).length;
        if (count) notices.push('Shared project notes updated: ' + count + '.');
      }
      return notices;
    },
  };
  return { journal, resumePath, dir, learns };
}
