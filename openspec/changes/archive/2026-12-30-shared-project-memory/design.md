## Context

The turn engine already journals Claude session tails, mirrors project Markdown to Git and derives Brain's index. Codex previously opted out. Team sessions use the same CLIs in separate Unix homes and bypass the normal chat bootstrap.

## Goals / Non-Goals

Preserve one project knowledge base and the privacy of individual histories. Permit native resume after a rebuild. No model in the control plane, login backup, raw transcript search across sessions, or change to a user's own host configuration.

## Decisions

1. Reuse the session journal's tail checks and retention. Keep the Codex rollout's original validated basename so its date directory can be reconstructed without a second database. Refuse ambiguous files. Restore before reopening a missing thread, never over a live one. Continue to verify CLI resume.
2. Use the existing Markdown contract, index, history and lint. Count Codex tool inputs with the same heuristic as Claude. Serialize the entire Brain update per project to keep simultaneous writers from publishing an older index. Preserve answer visibility rules.
3. Team members use the same journal functions keyed by the project and its private operator. Identify a turn with its run, member and id. Seed only primary homes before dispatch, compare against the dispatched version and save deltas. Keep both sides of conflicting edits. A private copy's omission cannot erase a colleague's work.
4. Stage all member transfers under the holder's private root. Execute reads and writes to member paths with that member's unprivileged identity. Keep raw transcripts away from the board and other members. Scope pinned decisions separately. A failed journal operation is logged without retrying a model turn.

## Risks / Trade-offs

Native persistence can change with CLI versions. Test the actual pinned binaries, including a clean home. Bounded member copies may exclude oversized notes. Stale findings require verification. A permission change starts a new private scope. Git history and the regular journal pruning policy remain available after rollback.
