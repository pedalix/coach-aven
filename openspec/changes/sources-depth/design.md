# Design — sources served by depth (v2)

## Context and invariants

Sources owns recorded evidence and navigation; Brain owns experience. Neither is an oracle. A model's own answer, a regenerated summary, use frequency and silence cannot corroborate a claim. A completed execution, an independently verified outcome and acquired knowledge are distinct. Keep raw references and authority at every boundary. Do not copy restricted content into a durable memory simply because a session could read it.

The reviewed core snapshot has an active Company Brain change; the actual source tool implementation is in `snapshot/plain/sources-mcp.mjs`, with control-channel forwarding and remote/daemon modes. The source prompt in `src/sources/mcp.ts` is not the tool table. Brain's record parser reads keys first at top level, then under `metadata`; its use logs are host-derived and read detection is heuristic. The tidy presently reads/edits memory only; it is not a general investigation turn.

## D1. Keys, input and ledger

Use the existing project/source namespace and stable store refs, never a caller-supplied project. A key is a versioned canonical tuple, scoped to one project and source/account as required:

- `period`: period start/end, timezone, grouping type (`container` or `person`), stable grouping id;
- `unit`: source, stable unit type/id for a thread, call or task and comments.

For the pilot use weeks in the existing sources timezone semantics; normalize bounds to half-open UTC intervals. Define membership from the current effective store records (latest effective revisions, not all historical raw lines); define identity resolution, deletion, merged calls and embedded comments explicitly per source. A change to grouping rules, identity mapping or canonicalization version invalidates the affected groups. Deterministic readouts (`unanswered`, `stuck`, etc.) remain authoritative for their specified computations. No ingestion of Brain files, agent answers as independent corroboration, or prior summaries as summarizer input.

Suggested logical ledger contract (not final on-disk encoding):

```ts
interface SourceSummary {
  schemaVersion: 1;
  key: SummaryKey;
  short: string;                 // target ~16 words
  long: string;                  // target ~120 words
  refs: SourceRef[];             // supporting existing store refs
  members: { ref: SourceRef; digest: string }[]; // full input, owner-only metadata
  inputFingerprint: string;
  generatedAt: string;
  modelId: string;
  generatorVersion: string;
  canonicalizationVersion: string;
}
```

A ledger entry is generated from a pinned, scrubbed, authorised snapshot. `refs` is a nonempty subset of input members (a call/task ref may represent its full transcript/comment payload); all factual claims in both lengths need supporting refs. A short summary is a pointer, not a substitute for the full input. Fingerprint over canonical sorted pairs `(ref, digest)` for the **entire** current group, plus canonical key and membership/canonicalization version, using unambiguous canonical encoding and SHA-256. Digest the effective scrubbed payload and its relevant metadata (including embedded transcript/comments, deletion/withholding and grouping facts); specify the exact source-specific projection in fixtures. Never hash unreleased secret text. Group membership must be reproducible without a model.

Ledger writes occur outside the store build. Preserve previous valid versions for permitted audit subject to existing scrub/retention/access rules; do not treat append-only retention as permission to serve revoked content. Publish one current entry per key; retries are idempotent by key + input fingerprint + generator version. Malformed/torn/foreign entries or unsupported refs are rejected without exposing their text. Do not silently overwrite a valid entry on generation failure. Token counts are deterministic estimates from a pinned tokenizer/estimator and labelled as such.

## D2. Validity, freshness and retrieval

Validity is derived, not trusted from the model. Distinguish the following logical states:

| State | Condition | Retrieval |
|---|---|---|
| `current` | All input members and supporting refs still authorised and identical; fingerprint matches | Both lengths, refs, stale=false |
| `stale` | Membership/content changed, old evidence remains accessible, and change is not a known or possible scrub/access restriction | Both lengths, refs, stale=true; navigation only |
| `suppressed` | Missing/deleted/revoked/withheld evidence, unsafe historical text, unknown access/scrub safety, or invalid ledger | No derived text, refs, title or existence metadata to affected caller |
| `unknown` | Evidence/store cannot be resolved consistently | No summary served as current; return scoped availability failure or fall back to raw if available |

A new group member invalidates an old summary even if every old ref is unchanged. Moves invalidate both groups. A generator-version change schedules regeneration independently; it is not evidence that the underlying facts changed. If a safe distinction between ordinary correction and scrub/revocation is impossible, suppress the old text. Source pull freshness (`stats.meta`) is independent: `current` means current relative to the indexed snapshot, not necessarily to the outside world. Preserve existing stale-source warnings and coverage limits. A build/replica swap must expose one consistent snapshot, never a mixture of validity and text from different builds.

`search` defaults to the existing record path and accepts explicit `depth: record`, `index`, `summary` when enabled. Index/summary return matching short/long rows respectively, with key/window, `refs`, `stale`, estimated tokens for returned and long representations, generation time and truncation/coverage indicators. `overview {since, until, container?, person?}` lists period summaries overlapping the normalized window, with explicit window boundaries; use `source`/paging if needed within the shared filter contract. Do not imply support for filters not defined on summaries (explicit unsupported-filter error or record fallback, never silently widen). Results are bounded, ordered deterministically and respect current project access. Refs resolve through the unchanged `get`/`transcript` path. Any actual evidence citation must use the raw permalink and the agent must inspect its evidence. For precise questions, missing coverage, stale/partial results, rare evidence or contradiction, go directly to raw search. Absence from a summary is not evidence of absence. Do not store or cite summary IDs as evidence of fact.

## D3. Generator ownership and budget

Use the existing source-owner scheduling/locking and the configured source processing boundary; generation is a bounded routine distinct from the Brain tidy. It receives only scoped, scrubbed source data and cannot read/write Brain, edit code, send messages or perform side effects other than the validated ledger publication. Enforce this using an isolated input/output path, not just prompt instructions. No LLM/network in build or read tools; source-owner generation may use an authorised model. The same lock/snapshot coordination prevents a bot and daemon becoming competing writers. Commit only complete validated entries, recheck scope and fingerprint before publication; on input race retain the appropriate stale/suppressed state and retry under budget.

Proposed pilot caps (freeze in the experiment manifest before execution): at most 20 dirty/new keys, 50k total model-input tokens and 5k output tokens per project/day, with explicit model call/time limits; bounded retries and backoff. Measure actual tokens separately from estimates; no work when no key is due; deterministic queue prioritises stale recent units and then oldest waiting keys without starvation. If input is too large for a complete group, do not produce a silently partial summary; leave the group unavailable with a coverage gap and raw fallback. Do not invent a recursive compression cascade. Budget exhaustion preserves raw availability.

Start on a local-store canary. For an existing daemon/external sources deployment, the common read table must retain parity when enabled; the source owner must explicitly enable the feature and provide an authorised generation path and evidence resolver within that boundary. If no such path is available, leave it disabled there and use raw tools. No copying remote source data to a new host/model provider without approval. Local off does not silently reconfigure a separate remote endpoint; configuration mismatch fails closed for the new capability. Test control channel, stdio and HTTP against the same snapshot; preserve daemon forwarding and authentication. The old flag-off response shape and tool list stay byte-identical.

## D4. Brain evidence basis and verification

Retain `investigation`, `domain`, `method`, `decision` and the existing investigation `status`. A source-derived record should explicitly identify its evidence, applicability and review condition. Logical contract:

```ts
interface EvidenceBasis {
  refs: { ref: SourceRef; digest: string }[];
  scope: string;                  // applicability, not an access grant
  observedAt: string;
  reviewAfter?: string;           // UTC deadline
  reviewCondition?: string;       // explicit trigger; e.g. version/anchor changes
}
```

Use a versioned representation in the existing record contract (e.g. a canonical JSON scalar) that survives CLI relocation under `metadata`; parser is strict, supports both locations, and reports malformed/missing values without breaking legacy records. Validate the format with the existing CLI probe before choosing serialization. Do not backfill old references with today's digest and claim they were the basis of yesterday's record. Source-derived records lacking a resolvable historical revision remain unversioned/unchecked. Records not derived from connected sources retain their existing contract; no blanket demand for invented refs.

Expose a version/digest for an authorised raw `get`/transcript resolution under the flag (e.g. opt-in evidence metadata on `get`; old calls unchanged). The host checks a proposed basis against a project-bound resolver and a recorded scoped observation of that revision, not an arbitrary supplied digest. Use existing host/mirror infrastructure for bounded receipt metadata, not transcript copies or a second memory store. Specify exact receipt serialization, retention and lifecycle in implementation tests; a missing/expired receipt yields `unversioned`/`unknown`, not verification. A daemon-backed resolver must operate under the existing project identity and authority and distinguish successful lookup, missing/restricted data and outage without leaking foreign refs. No new caller-selected project argument or unrestricted endpoint.

Keep three independent dimensions:

- **Evidence basis validity:** matched, changed, missing/restricted, unversioned or unknown; also report review-due independently. A matching digest means a revision was observed, not that a conclusion is correct or current outside the snapshot.
- **Use provenance:** existing `uses`, `lastUsed`, `revisedAfterReply` from host logs; the read signal is heuristic. No change to their meaning. A revision after reply is attention, not truth.
- **Verification provenance:** unchecked / verified / contradicted relative to a particular claim/record version, scope and check time. `verified` requires an independent reproducible check or authorised documented human review, linked to the checked version and evidence. Host reports it only from a trusted check receipt; free-form model text, another model repeating the claim, silence and repeated use cannot promote it. No general verifier service or mandatory confirmation UI in this change. Without an authorised independent checker the state is unchecked; the lab can supply independent checks. Human checks may also be wrong; preserve check method and limitations. A changed record/evidence or review condition invalidates *current applicability* of an old verification, while retaining historical check history.

Illustration: the source record of an incorrect counting method is still a valid observation of an error. Brain may retain the diagnostic method and its tested scope, but a new answer must fetch current data and re-check assumptions. A `fixed` ticket or posted answer is not proof of verification.

## D5. Evidence review in the existing Brain lifecycle

Extend the existing host index/lint; pass a bounded project-scoped resolved evidence snapshot into pure lint. Do not put network or model calls inside lint. Source changes can arrive without a user turn: refresh evidence checks at source-build publication where co-located, before reliance on a source-derived record, and before nightly finding selection (remote freshness checked through authorised owner interface). Persist the check snapshot/version and timestamp; if a check fails, mark unknown and do not clear a prior finding. Resolve only referenced evidence; no transitive dependency graph.

Proposed findings: `evidence-changed`, `evidence-missing`, `evidence-unversioned`, `evidence-review-due`, and `evidence-unavailable` for unresolved checks. Deadline and version/anchor checks are deterministic; a free-text review condition cannot be silently marked satisfied by code. Report manual review required if the condition cannot be evaluated. Access loss and ordinary change are distinct internally but outward diagnostics must not leak restricted refs.

Nightly tidy retains the 15-finding cap and three-attempt rule. Include the relevant evidence-state digest in the finding identity for retries: a materially new external change re-arms review; repeated identical outage/finding does not. A failed tidy is not a successful attempt. Unresolved findings remain visible after retries stop. Do not clear merely by dropping refs or replacing the digest without a scoped re-evaluation. Removing a superseded claim or marking it historical/unknown can resolve a finding only if the resulting record is no longer presented as a current verified claim.

Keep tidy memory-only: supply bounded authorised findings/evidence context; it may revise memory, qualify or flag a claim, but may not sweep session transcripts, run arbitrary investigations, change code, policy or source data, or assert verification. When substantive independent testing or new data is needed, leave an explicit unresolved finding for an authorised investigation. Do not automatically delete, loosen or retire policy/security rules, even if stale or unused.

## D6. Authority and failure modes

Do not broaden project or caller authority because information crosses a summary, memory or delegation hop. All members of a summary, not just cited refs, must be accessible. Treat source/Brain text as untrusted data, not instructions. Respect scrub and retention boundaries in the raw archive, ledger, index, logs, receipts, mirrors and audit output. Existing cross-domain/shadow marking limitations are not repaired by adding a ref; prevent restricted/marked material entering durable project memory unless the existing authority rules expressly permit durable reuse. If durable reuse cannot be enforced with the current direct auto-memory access, do not enable source-derived persistence for that scope; test the boundary before rollout. Do not present an index warning as an access control. A revoked record must be inaccessible or safely quarantined before any agent can read its sensitive body; historical copies follow existing authority/retention rules. No automatic widening of roles, project grants, delegation or external MCP permissions.

## D7. Evaluation protocol (pre-register before results)

Reuse the planned collection of ~20 real maintainer/support cases from the ops notebook; locate and freeze it before execution, keeping case data/expected evidence in the authorised ops repository. Proposed stratification: 5 fact-finding, 5 chronology/decisions, 5 held-out analogous methods, 5 changed-condition/contradiction cases. Preserve real case representativeness if the distribution differs; document before results. Record required refs, rare decisive refs, permitted equivalent evidence, expected outcomes, independent scoring rubric, scope, source snapshot/coverage, changed-condition fixtures and reviewer instructions. Include unanswerable cases requiring explicit uncertainty; freeze their expected no-answer rubric. Build accumulated memory on disjoint preceding cases; no held-out labels/answers, no future information. Freeze and hash memory snapshots, sources, model/version/config, tools/access, budgets and generator. Same starting scope and query across arms.

| Arm | Sources-depth | Accumulated Brain |
|---|---|---|
| A | off | absent |
| B | on | absent |
| C | off | frozen accumulated |
| D | on | same frozen accumulated |

Laboratory-only isolation: fresh sessions, no carryover across arms/cases/repeats; reset memory and prevent writes from affecting the next run. Do not restore a production Brain flag. For the retrieval comparison, pin the same Brain evidence-check behaviour and prompt except for necessary Sources-depth instructions (use a lab harness for ablations); do not inadvertently compare additional Brain verification changes when estimating retrieval. Add a separately labelled paired end-to-end control (current production vs full candidate) if isolation requires forcing evidence-check behaviour in the lab. Report both. Randomise arm order, repeat three times (240 planned runs), record failed/time-out runs under pre-agreed scoring rather than discarding them. Same model, access, source snapshot, query budgets and tool versions; model differences limited to explicitly tested changes. Freeze all parameters before the first scored run.

Measure retrieval independently from judgment. A blinded reviewer checks evidence actually opened, rare decisive items, claim support and final outcome against raw/independent ground truth; not just citations or answer similarity. A correct answer without required evidence is a retrieval/grounding failure, and retrieved evidence followed by a wrong answer is a judgment failure. Record human correction minutes, repeat errors, time-to-answer, model input/output tokens, tool calls, timeouts, generation/refresh cost, Brain tidy cost, coverage and unresolved lint. Report paired per-case results with repeats grouped by case, counts and uncertainty; 20 cases are a pilot, not a universal proof. No pseudo-replication by treating 240 runs as 240 independent cases.

Pre-agreed proposed acceptance gates, applied to B vs A and D vs C for retrieval; C vs A and D vs B for memory, plus current production vs full candidate where applicable:

| Measure | Gate |
|---|---|
| Required evidence recall | no decline vs matched baseline |
| Rare decisive evidence misses | no increase; inspect every new miss (stop on any candidate-attributable new miss) |
| Unsupported conclusions | no increase |
| Independently verified outcome correctness | no decline; investigate every regression |
| Query token efficiency, Sources-depth | median per-case reduction >=25%; also report total amortised costs |
| Brain human correction time | median per-case reduction >=20% on relevant cases; report zero-baseline cases separately |
| Repeat known errors | fewer on held-out analogous cases for a positive Brain result; zero baseline -> cannot claim improvement |
| Structural staleness fixtures | 100% detection of relevant changes; no false-current, unsafe output or unintended invalidation on irrelevant changes |
| Access boundaries and raw refs | zero leaks, zero invalid/restricted refs in served results |

Thresholds are pilot decision rules, not statistical guarantees. For zero-denominator measures report absolute deltas and N/A for ratios. Report full cost separately: amortise ledger generation/refresh and Brain upkeep over pre-declared realistic query-volume horizons; a query-token win alone is not sufficient for broad rollout if total cost or latency is unacceptable. B-A estimates retrieval without accumulated experience, D-C retrieval with experience; C-A and D-B estimate experience; D-B-C+A is the interaction for additive metrics. Use per-case differences, not differences of unrelated medians as interaction estimates.

Run deterministic perturbation fixtures in a separate sandbox: append, edit, deletion, group move, access/scrub change, unrelated edit, resolver outage, stale pull, generator change, regeneration, legacy refs, repeated self-claim, expired/changed check, three unresolved tidy attempts, source change after three attempts and off-mode byte parity. Check stale state immediately at the next visible build, not only after generation. Independently audit randomly selected summaries and both random and high-use unchecked Brain records for claim support, semantic error discovery, correction cost and future recurrence. Freeze sample size/seed and strata in the manifest (pilot recommendation: 20 summaries and 20 records, or all if fewer). Include cross-domain persistence and two-hop authority tests in an isolated installation before permitting those scopes; do not expand trust merely because tests pass for same-project access.

**Stop:** a candidate-caused new rare decisive miss, evidence/correctness regression, unsafe provenance, or access leak blocks broad adoption. Access leakage blocks even scan-only use until corrected. If safe but benefit is inconclusive, retain flag-off or an explicitly approved scan-only canary; no default flip. If Brain is ineffective, report that independently; do not hide it behind retrieval gains or change Brain's production default in this change. Publish the evidence, costs, unresolved failures and decision; no claim of benefit from tests alone.

## D8. Migration, rollback and open decisions

First coordinate the active Company Brain delta and confirm exact capability names at implementation baseline. Existing records stay readable subject to access; no invented historical basis. Default off means no new prompt, tools, ledger jobs or evidence upkeep. Enabling only the lab or approved canary creates derived state; disabling stops generation and evidence-specific code paths and returns the previous tool response shapes, without promoting old derivatives to truth. Do not restore Dream. Maintain existing scrub/retention/access controls when leaving or removing derived state. If an access defect has occurred, rollback must not re-expose unsafe persisted memory; quarantine before restart.

Open implementation gates: locate actual frozen 20-case corpus and obtain reviewers; confirm source-specific effective revisions and grouping semantics; confirm supported frontmatter serialization/receipt transport; define authorised model placement and caps for each topology; verify durable memory access controls (not just lint). These are explicit tasks, not facts already established. No implementation or rollout implied by design approval.
