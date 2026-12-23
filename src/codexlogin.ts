// The bot renews the installation's ChatGPT login for Codex (OpenSpec codex-agent-hardening D1, D2). Codex asks its
// client for a fresh access token when OpenAI refuses the one it has (codexSession.ts); the client is the bot, and the
// login's refresh token lives in the bot's login file — never in a sandbox. So the bot does what the Codex CLI does
// for itself: one request to the issuer's token endpoint, the answer written back to the file.
//
// What is asked and what the answer means is codex.ts (pure). Here: the file, the request, and two rules a refresh
// token needs because its use spends it — renewals of one file run one at a time, and a file renewed a moment ago
// (by a session that asked first, or by a person's `codex login`) is used as it is.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { applyCodexRenewal, codexLoginRenewedAt, codexRenewalFailure, codexRenewalRequest, resolveCodexCredit, type CodexCredit } from './codex.js';
import { log } from './log.js';

/** A login renewed less than this ago is not renewed again: the sessions that asked a moment later take its token. */
export const LOGIN_FRESH_MS = 60_000;
const REQUEST_TIMEOUT_MS = 45_000; // the CLI's own

export interface RenewDeps {
  read: (path: string) => string;
  /** Replace the file's content in one step (a reader never sees half a login). */
  write: (path: string, text: string) => void;
  fetch: (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; ok: boolean; text: () => Promise<string> }>;
  now: () => number;
}

const fsDeps: RenewDeps = {
  read: (p) => readFileSync(p, 'utf8'),
  write: (p, text) => {
    const tmp = `${p}.renew-${process.pid}`;
    try {
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, p);
    } catch (e) {
      rmSync(tmp, { force: true }); // never a second copy of the login left beside it
      throw e;
    }
  },
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
};

const running = new Map<string, Promise<CodexCredit>>();

/**
 * The login file's credit after a renewal. Rejects with a short reason in words (it becomes part of a turn's error:
 * codex.ts codexFailureText) — never with a token, and never with the body of OpenAI's answer.
 */
export function renewCodexLogin(path: string, deps: Partial<RenewDeps> = {}): Promise<CodexCredit> {
  const already = running.get(path);
  if (already) return already;
  const p = renew(path, { ...fsDeps, ...deps }).finally(() => running.delete(path));
  running.set(path, p);
  return p;
}

async function renew(path: string, d: RenewDeps): Promise<CodexCredit> {
  let raw: string;
  try {
    raw = d.read(path);
  } catch {
    throw new Error(`the login file ${path} cannot be read`);
  }
  let login: unknown;
  try {
    login = JSON.parse(raw);
  } catch {
    throw new Error(`the login file ${path} is not JSON`);
  }
  const renewedAt = codexLoginRenewedAt(login);
  if (renewedAt !== undefined && d.now() - renewedAt < LOGIN_FRESH_MS && d.now() >= renewedAt) return subscription(path, raw);
  const req = codexRenewalRequest(login);
  // The request spends the refresh token: a renewed login that cannot be written afterwards would be lost for good.
  // So the file is replaced with itself first — the same step the renewed one takes.
  try {
    d.write(path, raw);
  } catch (e) {
    throw new Error(`the login file ${path} cannot be written (${(e as NodeJS.ErrnoException)?.code ?? 'error'}) — the bot must be able to replace that file`);
  }
  let res: Awaited<ReturnType<RenewDeps['fetch']>>;
  let body = '';
  try {
    res = await d.fetch(req.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req.body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    body = await res.text();
  } catch (e) {
    throw new Error(`OpenAI's login service could not be reached (${e instanceof Error ? e.name : 'error'})`);
  }
  let answer: unknown;
  try {
    answer = JSON.parse(body);
  } catch {
    answer = undefined;
  }
  if (!res.ok) throw new Error(codexRenewalFailure(res.status, answer).why);
  const text = JSON.stringify(applyCodexRenewal(login, answer, new Date(d.now())), null, 2) + '\n';
  // Somebody logged in by hand while the request ran (it may take most of a minute): that login is the newer one,
  // and the renewal of the old one must not replace it.
  let current = raw;
  try {
    current = d.read(path);
  } catch {
    /* gone meanwhile: the renewed login is written below */
  }
  if (current !== raw) {
    log.info(`codex: the login file changed during the renewal — the file's login is used (${path})`);
    return subscription(path, current);
  }
  try {
    d.write(path, text);
  } catch (e) {
    // The renewed login is lost with this process, and the old refresh token is spent: say exactly that.
    throw new Error(`the renewed login could not be written to ${path} (${(e as NodeJS.ErrnoException)?.code ?? 'error'}) — the bot must be able to write that file`);
  }
  log.info(`codex: the ChatGPT login was renewed (${path})`);
  return subscription(path, text);
}

/** The credit of a login file's text; a file without a ChatGPT login has nothing to renew. */
function subscription(path: string, raw: string): CodexCredit {
  const credit = resolveCodexCredit({ CODEX_AUTH_FILE: path }, undefined, () => raw);
  if (credit.kind !== 'subscription') throw new Error(`the login file ${path} holds no ChatGPT login`);
  return credit;
}
