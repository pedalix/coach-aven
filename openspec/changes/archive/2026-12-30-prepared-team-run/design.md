## Context

The holder alone admits work. The same workspace may be viewed on a linked node. The interface already has one project history, a form and a report. A change to a project's configuration freezes ongoing work by design.

## Goals / Non-Goals

Make it practical to launch a prepared assignment after a rehearsal. Preserve explicit operator consent, private history and the single active run. No new store or agent tools.

## Decisions

1. Read an optional private JSON sidecar beside the ledger, validated against the owner digest, revision and member set. Whitelist display and draft fields. The browser only fills the form.
2. Use a distinct command for archival and launch. The synchronous transaction checks the viewed run and establishes one new run. Preserve the previous report without a decision. A holder that does not know this command refuses it. Acceptance after profile change is confined to a sealed report without a pin.
3. Match a check explanation against the current profile or the recorded run at the same revision. Availability for execution still follows the current profile and dispatch gates.
4. Read project notes only on request under the same authenticated workspace route. Resolve the journal key on the holder. Return bounded titles or one screened topic. Render on the viewing node.

## Risks / Trade-offs

A prepared assignment can age. Show its text, allow edits and drop any draft that no longer matches its input. Concurrent updates invalidate an archival command. An archive is terminal, keeps the full history and grants no acceptance.
