## Why

A project loses its saved knowledge and the ability to resume a conversation after a sandbox rebuild when it switches to Codex. Web teams also bypass both journals. This belongs to the project and memory blocks. The same project authority should guard the same knowledge for either provider.

## What Changes

- Adapt Codex threads to the existing session journal. Keep the provider's original transcript private and restore a missing thread before resuming.
- Teach Codex to read and update the project's existing Markdown records, mirror them and account for usage in Brain.
- Run the same hooks for Web teams with isolated homes. Preserve operator ownership and blind reading. Apply only a member's changes and retain competing edits.
- Keep the operator's decisions separate from learned notes. No provider gains access to the other provider's raw sessions, personal databases, secrets or other projects.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-journal` covers both providers in containers.
- `company-brain` shares project knowledge across providers.
- `ensemble` uses both project journals and preserves independent review.

## Impact

People can switch providers without losing project notes. Each CLI resumes its own conversation. No new reader, command, flag or project permission is needed. The bot stores more private data under the existing retention rules. The previous version can ignore the new files, and existing histories are preserved. No destructive migration, changes to host projects, user login backups, external sync, autonomous approvals or new model calls on the host.
