// The agent a project's sessions run (OpenSpec codex-agent): Claude Code (claudeSession.ts) or Codex
// (codexSession.ts). `AgentSession` is what the chat session (tasks.ts) calls on either — the one seam between the
// turn engine and the process in the sandbox. Nothing above tasks.ts knows which agent answers.
import type { InjectOutcome, OnQuestion, SessionIdleState, TurnResult, TurnUsage } from './claudeSession.js';
import type { RateLimitInfo } from './ratelimit.js';

export const AGENT_KINDS = ['claude', 'codex'] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export interface AgentSession {
  /** The agent's conversation id (Claude's session id, Codex's thread id): persisted, resumed on the next open. */
  sessionId(): string | undefined;
  isDead(): boolean;
  /** The sandbox session command's coordinates, for persistence → a restarted bot reattaches (Claude) or ends it (Codex). */
  attachInfo(): { sessionKey: string; cmdId: string } | undefined;
  hasLedger(): boolean;
  injectRefusal(): string | undefined;
  backgroundTasks(): unknown[];
  pendingTurnTakenUp(): boolean;
  idleState(): SessionIdleState;
  markExited(): void;
  memoryReads(): string[];
  open(): Promise<void>;
  send(text: string, onStep?: (s: string) => void, signal?: AbortSignal, onQuestion?: OnQuestion, onLongRunning?: () => void, uuid?: string): Promise<TurnResult>;
  inject(text: string, o: { uuid: string; label?: string; onSlow?: () => void }): Promise<InjectOutcome>;
  recoverInjected(o: { uuid: string; writtenAt: number; label?: string; onSlow?: () => void }): Promise<InjectOutcome>;
  adoptInflight(onStep?: (step: string) => void, signal?: AbortSignal, onLongRunning?: () => void, uuid?: string): Promise<TurnResult>;
  close(): Promise<void>;
  // The callbacks the chat session re-points (see ClaudeSession for each one's meaning).
  onIdleResult?: (text: string) => void;
  onIdleUsage?: (info: { usage?: TurnUsage; isError: boolean; durationMs: number }) => void;
  onLedgerMismatch?: (info: { expected?: string; actual: string[] }) => void;
  onTool?: (server: string) => void;
  onRateLimit?: (info: RateLimitInfo) => void;
}
