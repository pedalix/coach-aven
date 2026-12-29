import type { Ledger } from '../../ensemble/store.js';
import { receipt } from './checklabels.js';
import { escapeHtml, markdownToHtml, plainText } from './webformat.js';

// Only the viewer serving the browser may render HTML. The holder (possibly another
// node) supplies ordinary text. Replace any field of the same name on every GET.
// Keep raw strings for search, editing, copy and export, without touching the journal.
export function ensembleView(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const { run, events, notes, profile } = snapshot as ReturnType<Ledger['read']>;
  const formatted = new Map<string, string>();
  const receipts: Record<number, ReturnType<typeof receipt>> = {};
  const add = (s?: string) => {
    if (typeof s !== 'string' || !s || s.length > 8000 || formatted.has(s)) return;
    const html = markdownToHtml(s).html;
    // A one-line plain value needs no second copy over the wire.
    if (html !== '<p>' + escapeHtml(s) + '</p>\n') formatted.set(s, html);
  };
  const topic = (snapshot as { topic?: { text?: string } }).topic;
  if (topic) add(topic.text);
  if (Array.isArray(events))
    for (const e of events) {
      if (e.actor !== 'system') add(e.text);
      if (run && e.kind === 'checked') receipts[e.n] = receipt(e, run.checks);
    }
  if (Array.isArray(notes)) for (const note of notes) add(note.text);
  if (Array.isArray(profile?.members)) for (const m of profile.members) add(m.task);
  if (run) {
    add(run.goal);
    add(run.report);
    const d = run.decision;
    if (d) for (const s of [d.summary, d.dissent, d.gaps, d.next]) add(s);
    for (const m of run.members) {
      add(m.task);
      for (const observation of [m.result, m.checkpoint]) {
        add(observation?.text);
        add(observation?.evidence);
      }
    }
    for (const t of run.tickets) add(t.text);
    for (const e of run.proofs ?? []) {
      if (e.actor !== 'system') add(e.text);
      if (e.kind === 'checked') receipts[e.n] = receipt(e, run.checks);
    }
    for (const item of run.handover.remaining) add(item.task);
  }
  return { ...snapshot, webMarkdown: [...formatted], webReceipts: receipts, webTitle: run ? plainText(run.goal, 180) : '' };
}
