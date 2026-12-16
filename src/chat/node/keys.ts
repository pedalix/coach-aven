// How a conversation between two nodes is named, on each of them (OpenSpec node-chat, design D1, D3). The core thinks in
// a conversation and a thread in it; here a conversation is one node's talk with one project of another, a thread the id
// of its first message.
//
//   node:<asking node>.<print of its key>:<slug>              where the project is: the conversation itself; its
//                                                             sessions' keys are `node-chat:thread:<id>`
//   far:<organisation>:<project's node>.<print>:<slug>        where the person is: the copy their web chat shows
//
// A node's signing key is part of the name on both sides: a machine that takes the name of one that left finds none of
// its conversations (the spec's *A name taken over*), and a copy never goes on with another machine's. The parts name
// folders and files and come from other nodes and from browsers, so every one must be plain.

import { createHash } from 'node:crypto';

const PLAIN = /^(?!\.{1,2}$)[A-Za-z0-9._@-]{1,128}$/;

/** A node as a folder is named after it: its name and the print of its signing key. */
export const nodeFolder = (node: string, key: string): string => `${node}.${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;

export const servedConv = (node: string, key: string, slug: string): string => `node:${nodeFolder(node, key)}:${slug}`;

/** The folder of the asking node and the project of a served conversation; none for anything else. */
export function parseServed(conv: string): { from: string; slug: string } | undefined {
  const m = /^node:([^:]+):([^:]+)$/.exec(conv);
  return m && PLAIN.test(m[1]!) && PLAIN.test(m[2]!) ? { from: m[1]!, slug: m[2]! } : undefined;
}

/**
 * Somebody who writes from another node, as this node's chat ids read: whom that node says they are (`web:mira`), and
 * the node. Never an id of this node's own chats, which name no node.
 */
export const farUser = (as: string, node: string): string => `${as.replace(/[^A-Za-z0-9._@-]/g, '.').slice(0, 128)}@${node}`;

/** The buttons of a conversation that act across nodes: Stop, an answer to an agent's question, and a proposed change's Apply and Dismiss. */
export const PRESSES: ReadonlySet<string> = new Set(['cancel_turn', 'answer_q', 'submit_q', 'proposal_apply', 'proposal_dismiss']);

/** A project of another node as this node's web chat shows it: one room. */
export interface FarRoom {
  org: string;
  node: string;
  slug: string;
}
export const farConv = (r: FarRoom, key: string): string => `far:${r.org}:${nodeFolder(r.node, key)}:${r.slug}`;

export function parseFar(conv: string): (FarRoom & { folder: string }) | undefined {
  const m = /^far:([^:]+):(([^:]+)\.[0-9a-f]{16}):([^:]+)$/.exec(conv);
  return m && [m[1]!, m[2]!, m[4]!].every((x) => PLAIN.test(x)) ? { org: m[1]!, folder: m[2]!, node: m[3]!, slug: m[4]! } : undefined;
}
