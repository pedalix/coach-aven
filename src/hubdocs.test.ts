// docs/hub.md shows a `HUB_CONFIG`: the example must be a configuration the hub accepts, parsed by the hub's own parser
// (the placeholders an operator fills in with `orch hub keygen`'s output stand in as keys), and the hub keeps no
// directory of organisations: a configuration with `orgs` is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseHubConfig } from '../hub/src/config.js';

const page = readFileSync(fileURLToPath(new URL('../docs/hub.md', import.meta.url)), 'utf8');
const examples = [...page.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!).filter((j) => j.includes('"registration"'));
const filled = (j: string): string => j.replace(/<[^>"]*>/g, 'A'.repeat(43));

test('docs/hub.md: its HUB_CONFIG example parses as the hub’s configuration', () => {
  assert.equal(examples.length, 1);
  const cfg = parseHubConfig(filled(examples[0]!));
  assert.equal(cfg.registration, 'open');
  assert.equal(cfg.reserved.northwind, null);
});

test('a configuration that carries `orgs` is refused like any other unknown key', () => {
  const cfg = JSON.stringify({ ...JSON.parse(filled(examples[0]!)), orgs: {} });
  assert.throws(() => parseHubConfig(cfg), /unknown key "orgs" in the configuration/);
});
