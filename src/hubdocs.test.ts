// docs/hub.md shows a `HUB_CONFIG` with a directory (OpenSpec organisation-membership 4.5): the example must be a
// configuration the hub accepts, parsed by the hub's own parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { orgEntry, parseHubConfig } from '../hub/src/config.js';

const page = readFileSync(fileURLToPath(new URL('../docs/hub.md', import.meta.url)), 'utf8');
const examples = [...page.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!).filter((j) => j.includes('"registration"'));

test("docs/hub.md: the directory example parses as the hub's configuration and serves the entry it names", () => {
  const withOrgs = examples.filter((j) => j.includes('"orgs"'));
  assert.equal(withOrgs.length, 1);
  const cfg = parseHubConfig(withOrgs[0]!);
  assert.deepEqual(orgEntry(cfg, 'bluefin'), {
    name: 'bluefin',
    issuer: 'https://login.bluefin.example/realms/staff',
    clientId: 'aven-nodes',
    operators: 'aven-operators',
    groupsClaim: 'groups', // the two defaults, filled in
    signInHours: 12,
  });
  assert.equal(orgEntry(cfg, 'harbor'), undefined);
});
