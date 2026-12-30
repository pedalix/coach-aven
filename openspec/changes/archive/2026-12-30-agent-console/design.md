## Context

The node picture is shared by several surfaces. A grant to read that picture must not grant
access to the text of a project's instructions. A session can also outlive a registry reload.

## Decisions

1. Keep the existing `see` ask for the signed-in person. Build the matrix from that picture.
   Ask for operator status on each instruction request, explicit connection edit or suggestion
   decision. The node JSON and map carry no prompt fields. Return preview text on a separate
   same-origin, CSRF-checked POST with `no-store`. Never log the body or a JSON parse error.
2. Share the session builder with a real open. Reuse hook, review, tracker, routine and outbox
   framing on synthetic data. Label the source read when the registry loaded. Persist two
   digests and a timestamp per saved session open. A reattach keeps the previous values.
   Avoid storing a second copy of the instructions or inspecting chat history.
3. Identify rows by kind and holder, including organisation for a peer and project for a direct
   MCP. Display names from local built-ins and existing replies. Browser imports supplement
   absent listings for one tab. A probe could start a command or disclose a credential.
4. A confirmed local edit is a `change` ask with the web person as speaker, guarded by the
   version the person reviewed and rechecked during the write. A pending proposal reuses
   its signed action and current decision path. `need` has neither an edit nor an Apply action.
   Key it by workspace, project, organisation, tool reference, directness and method. Keep the
   first supplied goal, count repeats and expire idle suggestions.

## Model

The who is a signed-in reader, an operator or a proposing session. The what is the node or an
existing project connection. The holder checks the rule for each ask. This preserves
`nothingWithoutARule`, `changesAreRecorded`, `organisationsDoNotMix`, `onlyWhatIsPlugged` and
`riskyWasApproved` in `openspec/model/aven.qnt`. The cases `pictureNeedsARuleTest` and
`pluggedIsNotAllowedTest` explain why a viewer, a connection and a call are distinct.

## Trade-offs and rollout

See [the guide](../../../../docs/agent-console.md) for the data flows. Synthetic input avoids
fetching conversations and provider state. A saved listing can be old, so show the timestamp.
Redaction is best effort. Review operator visibility of free text before rollout. Existing
`RULES` and `CONFIG_WRITES` switches govern the feature. An older image ignores the optional
session fingerprints, goals and suggestions.
