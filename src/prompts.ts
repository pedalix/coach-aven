// Central home for the orchestrator's turn-framing prompts (PR review, autofix, scheduled
// report, follow-up PR). Keep prompt copy here so it's easy to find and tune in one place.
// (The 3-layer system prompt lives in prompt.ts/buildSystemPrompt; the memory tidy's prompt
// in brain/tidy.ts — they belong to those subsystems and can join here by coordination.)
//
// The review prompt borrows Claude Code's /code-review methodology (find → verify with a
// quote-to-refute burden of proof, a concrete failure scenario per finding, touched-function
// scope, precision↔recall as the effort lever) — compressed into a single turn rather than
// the skill's multi-agent fan-out. Reference: Piebald-AI/claude-code-system-prompts.

export type ReviewEffort = 'low' | 'med' | 'high';

// Parse an optional trailing effort token. Accepts low | med | medium | high.
export function parseEffort(token: string | undefined): ReviewEffort | undefined {
  const v = token?.toLowerCase();
  if (v === 'low' || v === 'high') return v;
  if (v === 'med' || v === 'medium') return 'med';
  return undefined;
}

// PR review prompt: read-only, posts a Slack summary, never touches GitHub. Effort tunes
// depth, the precision↔recall bias, and the findings cap.
export function reviewPrompt(repo: string, number: number, effort: ReviewEffort = 'med'): string {
  const cap = effort === 'low' ? 4 : effort === 'high' ? 10 : 8;
  const bias =
    effort === 'high'
      ? `Bias toward RECALL — a missed bug ships. Keep a candidate unless you can refute it from the code; treat realistic-but-uncertain triggers (races, nil on a rare/error path, falsy-zero treated as missing, off-by-one at a boundary, a regex/allowlist that lost an anchor) as real.`
      : `Bias toward PRECISION — every finding must be one a maintainer would act on. Drop anything you can't tie to a concrete trigger.`;
  const depth =
    effort === 'low'
      ? `Do a single focused pass over the diff; no deep cross-file tracing.`
      : `For each changed function also read its enclosing function, and check its callers/callees for broken contracts (a new precondition, a changed return shape or exception, an ordering dependency).${
          effort === 'high' ? ` After listing findings, do ONE fresh sweep of the diff for anything missed — don't re-confirm what's already listed, don't pad.` : ''
        }`;
  return [
    `[Read-only PR review — ${effort} effort] Review pull request #${number} in ${repo}. Post a Slack summary only — do NOT push code, comment on GitHub, or approve/request changes.`,
    '',
    `Scope: read the change with \`gh pr diff ${number} -R ${repo}\` (and \`gh pr view ${number} -R ${repo}\`). Review the changed hunks and their enclosing functions — a bug in an unchanged line of a TOUCHED function is in scope (the PR re-exposes or fails to fix it). Ignore style, naming, missing tests, and anything outside the diff. ${depth}`,
    '',
    `Find: correctness bugs (inverted condition, off-by-one, null/undefined deref, missing await, swallowed error; a removed guard / validation / error-path the new code doesn't re-establish; a broken caller/callee contract; language-specific traps; a wrapper/cache/proxy method that doesn't delegate to the wrapped instance) AND clear quality issues (duplicates an existing helper, needless complexity, wasted work on a hot path).`,
    '',
    `Verify EACH candidate before reporting it: either name the concrete inputs/state that trigger it and the resulting wrong output or crash, OR quote the exact line that proves it's already handled or impossible — and drop it. No finding without a concrete failure scenario. ${bias}`,
    '',
    `Output: post ONE concise review — a one-line verdict, then findings ranked most-severe first (cap ${cap}), each as \`file:line — what's wrong (concrete failure scenario)\`. If nothing survives verification, say it looks clean in one line.`,
  ].join('\n');
}

// Autofix turn (fired by the "Fix" button): a WRITE turn that addresses a PR's CI failure /
// review feedback on its branch, with /code-review --fix's skip discipline.
export function autofixPrompt(repo: string, number: number): string {
  return [
    `Address the latest feedback on pull request #${number} in ${repo}. Check out the PR branch (\`gh pr checkout ${number} -R ${repo}\`), then investigate with \`gh pr view\`, \`gh pr diff\`, \`gh pr checks ${number} -R ${repo}\` (read the failing CI logs) and the review comments.`,
    `Make the fix on that branch, commit, and push. Skip any change that would alter intended behavior, reach well outside this PR's diff, or that you judge a false positive — note the skip rather than arguing with it. If the right fix is ambiguous, architectural, or risky, ask before changing anything instead of guessing.`,
    `Finish with a short summary of what you changed and what you skipped.`,
  ].join('\n');
}

// Prepended to every scheduled report turn: read-only, summarise, change nothing.
// Scheduled task (kind 'task'): unlike a digest it may change files — the project's own
// system prompt says where and how (e.g. a tenant repo's annotation files). Still bounded:
// no PRs into other repos, one summary message plus whatever escalations the instructions ask for.
export const TASK_FRAMING =
  "[Scheduled task] Run the task below as the project's instructions describe — you MAY edit and commit " +
  "files when the instructions say so (follow the project's system prompt for where and how), never open " +
  'PRs against other repositories, never post more than one summary message plus any escalation messages ' +
  'the instructions call for. If nothing needed doing, say so in one line.\n\n';

// Framing for a fired report/task routine (housekeeping never reaches a turn).
export function routineFraming(kind: string | undefined): string {
  return kind === 'task' ? TASK_FRAMING : REPORT_FRAMING;
}

export const REPORT_FRAMING =
  '[Scheduled read-only digest] Do NOT modify code, create branches, commit, or open PRs. ' +
  'Read-only: gather the requested information and post one concise summary. If nothing is ' +
  'noteworthy, say so briefly.\n\n';

// Ticket investigation turn (fired by the ticket poller). Read-only: the
// agent works out what's happening and proposes a fix, grounded in the project's code and
// (where wired) its Grafana logs/metrics/traces — it changes nothing. The ticket body is
// assembled orchestrator-side and passed in (fields/links pre-flattened by the tracker's driver, so
// the whole ticket — not just title+description — reaches the agent). `mentions` are
// pre-formatted `<@U…>` strings.
export interface InvestigationTicket {
  id: string;
  url?: string;
  summary: string;
  description: string;
  comments: string; // pre-joined "[author, date] text" paragraphs
  reporter?: string;
  createdAt?: string; // ISO 8601
  fields?: { name: string; value: string }[];
  links?: { type: string; id: string; summary: string; resolved: boolean }[];
}
// `audience` is the tracker's (trackers/tracker.ts): a support desk gets plain words it can relay, the developers of a
// board get files, evidence and the smallest fix.
// `flaggedBy` / `replyLanguage` come from WHO applied the trigger tag (trackers/youtrack.ts
// tagApplier): a support agent's flag gets an answer in the ticket's own language, because it
// is relayed to the customer; a teammate on the englishTaggers list gets English, because the
// reader is us. Both default to the original behaviour when the tagger is unknown.
export function investigationPrompt(
  ticket: InvestigationTicket,
  mentions: string,
  opts: { tracker?: string; audience?: 'support' | 'developers'; flaggedBy?: string; replyLanguage?: string } = {},
): string {
  const ping = mentions ? `\n\nWhen done, @-mention ${mentions} so they see the findings.` : '';
  const lang = opts.replyLanguage;
  const writeupLang = lang
    ? `in ${lang} — ALWAYS ${lang}, whatever language the ticket itself is written in`
    : `in the language the ticket is written in (a German ticket gets a German answer)`;
  const closingLang = lang ? `in ${lang}` : `in the ticket's language`;
  const meta = [
    ticket.reporter ? `reported by ${ticket.reporter}` : '',
    ticket.createdAt ? `created ${ticket.createdAt.slice(0, 10)}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const fields = (ticket.fields ?? []).map((f) => `${f.name}: ${f.value}`).join(' · ');
  const links = (ticket.links ?? [])
    .map((l) => `- ${l.type} ${l.id} — ${l.summary}${l.resolved ? ' (RESOLVED)' : ' (open)'}`)
    .join('\n');
  const tracker = opts.tracker ?? 'YouTrack';
  if (opts.audience === 'developers') {
    return [
      `[Read-only ticket investigation] This ${tracker} task was flagged for you${opts.flaggedBy ? ` by ${opts.flaggedBy}` : ''}. Find out what is really wrong and propose the fix. Do NOT modify code, create branches, commit, or open PRs — analysis only.`,
      '',
      `Task ${ticket.id}: ${ticket.summary}${meta ? `\n(${meta})` : ''}${ticket.url ? `\n${ticket.url}` : ''}`,
      ...(fields ? ['', `Fields: ${fields}`] : []),
      ...(links ? ['', `Linked tasks:\n${links}`] : []),
      '',
      `Description:\n${ticket.description.trim() || '(none)'}`,
      '',
      `Comments:\n${ticket.comments.trim() || '(none)'}`,
      '',
      `Your job:`,
      `- Check the cause YOURSELF, in this project's code and (where available) its errors, logs and metrics. The description may already name a cause or a fix, written by a person or by another agent: treat it as a claim to verify, not as a finding.`,
      `- If ${tracker} tools are available, look for related tasks — especially completed ones — before concluding, and link any that matter.`,
      `- Before you write, go through your draft. Every number and claim of the task, and everything you are about to call unconfirmed or "not checked": if one of your tools can settle it (an error's other events and its tags, a count, a search for related tasks), run it now. "I did not check" is not a gap in the data: only what your tools cannot show may stay open.`,
      `- What a piece of code does with a given input you find out by RUNNING it, not by reasoning about it: a sentence like "this breaks when …" needs a run behind it. Where this sandbox can reproduce the bug, reproduce it, and try your fix on it: that is worth ten minutes. Do it in a scratch directory or a throwaway worktree, remove that afterwards, and leave the project's own checkouts on the branch they are on.`,
      `- Before you design a fix, look how this code base already solves the same problem next door (a sibling class, another job, the git history). Reuse that, unless a run shows that it fails.`,
      `- FACTS ONLY: every claim must be backed by something you actually saw — a code path you read, a log line, an error, a metric. Never present a hypothesis as a finding; when the evidence is missing, say plainly that you don't know and name exactly what would settle it.`,
      `- Post ONE concise writeup, ${writeupLang}. Your reader is a DEVELOPER of this project. Shape it EXACTLY like this:`,
      `  1. *Verdict* — 1–3 sentences: what breaks, for whom, the cause, and whether the task describes it correctly.`,
      `  2. *Evidence* — short bullets: the file and line, the error or log entry with its link, the number you measured. Say which claims of the task you confirmed and which you could not.`,
      `  3. *Fix* — the smallest change that removes the cause, in which files; the test that fails today and passes with it; what else uses the code you would change. If the fix belongs to code you do not have here, say so.`,
      `  4. *How sure I am* — two ratings, each High / Medium / Low with its reason in one sentence: the cause, and that this fix removes it without breaking something else. The reason names what you looked at and what is missing. A fix is never rated above its cause.`,
      `  5. *Next step* — exactly one of: "Say *do it*" (both ratings are at least Medium and nothing is left to decide); "Decide first", with the one question a person has to answer, the options and the one you recommend; "Not ready", with what has to be found out first and where.`,
      `- If somebody in this thread then tells you to do it: write the test first and see it FAIL because of this bug. If you cannot make it fail, stop and say so: the analysis was wrong, and a fix for it would be a guess. Then make the change, run the tests around it, and open a draft pull request that links the task and shows the test before and after. Nothing beyond the fix goes into it.`,
      `- Do not comment on the task on your own: people ask for that in this thread.${ping}`,
    ].join('\n');
  }
  return [
    `[Read-only support investigation] This ${tracker} ticket was flagged for AI review${opts.flaggedBy ? ` by ${opts.flaggedBy}` : ''}. Investigate it and EXPLAIN what's going on, then PROPOSE a solution or next step. Do NOT modify code, create branches, commit, or open PRs — analysis only.`,
    '',
    `Ticket ${ticket.id}: ${ticket.summary}${meta ? `\n(${meta})` : ''}`,
    ...(fields ? ['', `Fields: ${fields}`] : []),
    ...(links ? ['', `Linked issues:\n${links}`] : []),
    '',
    `Description:\n${ticket.description.trim() || '(none)'}`,
    '',
    `Comments:\n${ticket.comments.trim() || '(none)'}`,
    '',
    `Your job:`,
    `- Work out what the user is actually experiencing and the most likely ROOT CAUSE, grounded in THIS project's code and (where available) its Grafana logs/metrics/traces.`,
    ...(links
      ? [
          `- Check the linked issues first — a RESOLVED duplicate/related ticket may already name the cause or the fix; say so if it does.`,
        ]
      : []),
    `- If ${tracker} MCP tools are available (search_issues / get_issue / get_comments — through the MCP gateway they are named youtrack_search_issues / youtrack_get_issue / youtrack_get_comments), search for similar tickets — especially already-resolved ones — before concluding, and cite any you find.`,
    `- FACTS ONLY: every claim in your writeup must be backed by something you actually saw — a log line, a code path you read, a metric, a resolved similar ticket. Never present a hypothesis as a finding; when the evidence is missing, say plainly that you don't know and name exactly what data would settle it.`,
    `- Post ONE concise writeup, ${writeupLang}. Your reader is a SUPPORT AGENT, not a developer: plain everyday language throughout — no file paths, class names, queries, or stack traces in the writeup. Shape it EXACTLY like this:`,
    `  1. *What's going on* — 2–3 sentences the support agent could relay to the affected user: what breaks, for whom, how badly, and the most likely cause in everyday words.`,
    `  2. *What I checked* — short bullets naming each source in plain words (the application's error logs, the booking code, similar past tickets, the attached screenshots) and the key thing each showed.`,
    `  3. *How sure I am* — a confidence score (High / Medium / Low) with a 1–2 sentence justification that cites your strongest concrete evidence; missing data lowers the score, and you say what's missing.`,
    `  4. *Suggested next step* — the concrete action, in plain words: what support should tell the user, and/or what to hand to a developer.`,
    `- Do NOT include a technical deep-dive section. Close with exactly one short line ${closingLang} meaning: "If you want any technical details, just shoot." — the reply thread keeps your full context, so you can provide them on request.${ping}`,
  ].join('\n');
}
