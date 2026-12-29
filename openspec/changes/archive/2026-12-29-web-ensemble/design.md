## Context

A job can require different tools at different times. Giving each step its own supervisor burns capacity, and agreeing on an answer cannot substitute for observing it. This design pairs a shared board and local initiative with a small deterministic contract. A single operator sets the outcome. Participants decide how to investigate it. The operator owns the final decision.

## Goals / Non-Goals

- A recoverable, observable run with a hard admission limit, bounded continuation, explicit decisions and an independent path for evidence.
- One privileged-capable project environment where peers trust one another. No hard isolation within that environment. Start a separate project when authority, inputs, software or adversarial separation differ.
- No new identity provider, model API, Slack or Teams workflow. No automatic release rights. Product-specific dependencies and rules belong to a brief or an independent checker.

## Decisions

1. **Who, what, rule, ask.** Who is an exact operator of the holder or its confirmed owner on the viewer. What is a dedicated project. An open ask from the viewer needs the holder's project rule plus a direct expiring grant keyed to both assignments. Recheck on each request. Preserve the personal-owner stories and guards in the model (`nothingWithoutARule`, `rulesKeepToTheirPin`, `sessionActsAsOwner`, `onlyWhatIsPlugged`, `riskyWasApproved`, `onlySpeakersCause`). Session tools bind the member at the host. A message carries no delegated authority.
2. **One ledger on the holder.** A synchronous SQLite transaction checks command identity, version and state and stores the snapshot, receipt and ordered events together. Persist intent before asynchronous effects. On a lost outcome, either reattach using the same native identity or require explicit reconciliation. Do not retry an uncertain effect. The viewer fetches pages, never a second mutable copy.
3. **Lightweight conventions.** Start with named commitments. Participants can negotiate, address each other, ask the human, queue for named resources and propose or start bounded new work. No permanent manager or prescribed plan. Use a fresh second reader for an independent observation. Restrict its context until it submits. A report contains claims, evidence and open issues. Humans can return work. A goal revision is conservative and reopens the entire run.
4. **Two persistence mechanisms.** Native Claude Code and Codex session continuity retains per-member context. The same durable scheduler gives both a next reason to act. It dispatches only after admission to the host's capacity, waits on missing input, and halts on a finite budget, repeated non-progress or unresolved failure. Account reported usage at turn boundaries. Never expose private reasoning.
5. **Trust boundary.** A prepared read-only input is copied per member with no remote credentials. Run each CLI as a dedicated unprivileged user. The Docker daemon and privileged scripts belong to the sandbox operator. Only exact preconfigured checks may run after a distinct, current human authorisation. Journal the outcome without raw script output. The outer host socket never enters this sandbox.
6. **Observe before steering.** Web Chat offers a concise status plus the full public board, outstanding requests, current limits, scoped controls, receipts and past runs. A pause closes admission. A stop also asks active models to stop. Already authorised checks run to their safe boundary.

## Risks / Trade-offs

- A privileged container is a shared trust domain. Separate user IDs, clone roots and session keys reduce accidental interference. Use different sandboxes or hosts for different permission models. Provider credentials needed by a CLI remain in its trust domain.
- Time and reported token limits guard admission. An in-flight tool or provider response can finish later and exceed a token target. Keep a wall-clock watchdog and record overruns.
- Independent inputs guard against anchoring through the orchestrator. External systems, covert channels and malicious code need separate isolation. A different family is a diversity heuristic.
- Concurrency is an experiment. Compare one, two and three participants on frozen tasks against verified observations, time, cost, corrections, waits and collisions. Expand only for demonstrably uncovered work. Do not equate parallelism with quality.

## Delivery plan

1. Verify invariants and recovery offline. Replay races, expired permissions, misleading messages, duplicate tool calls, contention and budget exhaustion.
2. Prepare one dedicated input and sandbox. Prove a local mixed-provider run including a round trip through human intervention, restarts and a named check.
3. Expose that same workspace through one authenticated owner link. Exercise both viewports, loss of grant, stale tabs and reconnection. Stop on any cross-project reach.
4. Run a small read-only comparison on a real brief. Verify a clean second observation. Compare with a solo baseline before adding seats.
5. Separately qualify any future write adapter against exact revisions, upstream rules, independent external verification and reconciliation. Gate expansion on measured benefit. No implicit promotion to writes.

## Migration plan

Ordinary projects need no configuration change. Provision a dedicated profile and bind mounts only on the holder. Add a scoped personal route only where wanted. To roll back, stop intake, wait for privileged operations, close the run, withdraw the route and profile and restore the previous image. Keep the ledger and existing grants.
