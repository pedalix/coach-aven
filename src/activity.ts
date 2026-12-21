// What happens on a node, as it happens (OpenSpec topology-map D5): small events the running bot publishes and the
// web chat's page *Map* draws — a turn in a project, a call of one of its own MCP servers, an ask the node decided, a
// task between agents, a message held for a person's Send. In memory only: a publish with no subscriber does nothing,
// and a page that was closed misses what happened meanwhile.
//
// No text, by construction, as the record's line (record.ts): every field below is a name, a verb or a state. A
// message, a tool call's input or its result has no field here, so a publisher that holds one cannot hand it over.
// Even so a name can be personal (`on` may be `session:<conversation key>`), so these events never leave the process:
// the page gets what `activityMarks` (topologymap.ts) makes of them, the map's element ids and a mark.
//
// One instance per node, passed through the composition roots' deps, never a module global: the control plane's
// end-to-end tests run several nodes in one process, and their activity must not mix.

import type { Verb } from './rules.js';
import type { Via } from './record.js';
import { log } from './log.js';

export type Activity =
  /** A turn really started or ended in a project (not when it was queued). */
  | { kind: 'turn'; project: string; state: 'started' | 'ended'; failed?: true }
  /** A session called a server the bot does not serve itself: one of its project's own MCP entries. */
  | { kind: 'tool'; project: string; server: string }
  /** The node decided an ask: `project` is the asking session's, when the session is this node's; `from` the node it came from. */
  | { kind: 'ask'; via: Via; from: string; project?: string; may: Verb; on: string; answer: 'done' | 'refused' }
  /** A task between agents: `from` the asking project here, `to` its target as the task names it (`slug` or `node/slug`). */
  | { kind: 'task'; from: string; to: string; state: 'submitted' | 'completed' | 'failed' | 'canceled' | 'rejected' }
  /** A message of `project`'s held for a person's Send, or released (sent or dropped). */
  | { kind: 'held'; project: string; released?: true };

export interface ActivityBus {
  publish(a: Activity): void;
  subscribe(fn: (a: Activity) => void): () => void;
}

export function createActivity(): ActivityBus {
  const subs = new Set<(a: Activity) => void>();
  return {
    publish(a) {
      // A subscriber's failure is its own: the publisher is a turn, an ask or a task that must not fail for a page.
      for (const fn of subs) {
        try {
          fn(a);
        } catch (e) {
          log.warn(`activity: a subscriber failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}
