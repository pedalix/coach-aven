# Proposal

## Why

Within two days (2026-12-14/15) waiting for a ship's end went wrong three times: a false alarm about an installation
that was only restarting, a turn ended on "I will check in a couple of minutes", and ten minutes of a shell loop on a
release number the agent had worked out itself. `progress` answered at once and gave no way to wait, so every agent
made up its own.

## What Changes

- `progress` takes an optional `wait`, in seconds: the call answers as soon as the ship has ended, or when the time is
  up, with the same text as today (for a running ship the head "has NOT ended … so far" and its lines). Without `wait`,
  or with 0, nothing changes. With no ship, or one that has ended, it answers at once.
- The ceiling is 90 s, under the 115 s after which the calling node ends a tool's call (`TOOL_CALL_MS`); a larger value
  is cut to it, and the description says so. A test keeps the ceiling under that limit.
- The wait is a timer: while one call waits, the server answers every other call.
- The descriptions of `fleet`'s and `release`'s `ship` and of `progress` teach the order: after `ship`, `progress`
  with `wait` until `ended`; never wait by a version worked out by hand; do not end the turn while the ship runs.
- The pause comes into the fleet's functions from their dependencies (`FleetDeps.sleep`), as the clock does.

## Impact

`src/fleet.ts` (pure, tested in `src/fleet.test.ts`), `src/fleetcli.ts` (the real timer; the concurrent call tested
in `src/fleetcli.test.ts` over a real listener), `infra/deploy/README.md`, the skill `ship`. The answers themselves do
not change.
