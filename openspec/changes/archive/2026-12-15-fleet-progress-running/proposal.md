# Proposal

## Why

On 2026-12-15 an agent read `progress` answering `running since …` over a last line `bot-1 Recreated`, decided a minute
later that the ship was stuck and ended its turn with a false alarm. That installation took 74 s to restart, and the
ship ended with exit status 0. The answer said "running" and nothing else: it did not say that the end is still to
come, how long the ship has run, or that the installation being shipped looks broken while it restarts.

## What Changes

- While a ship runs, `progress` says that it has NOT ended, how long it has run so far, that its end is only `ended`
  with an exit status (so: ask again), and that the `status` and `logs` of the installation it is on prove nothing
  meanwhile. Then the ship's lines, as before.
- The description of `progress` the agent sees says the same in one sentence.
- The clock comes into the fleet's functions from their dependencies (`FleetDeps.now`), so the tests fix it.

## Impact

`src/fleet.ts` (pure, tested in `src/fleet.test.ts`), `src/fleetcli.ts` (the real clock), `infra/deploy/README.md`,
the skill `ship`. The answers of an ended ship and of none do not change.
