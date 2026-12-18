#!/usr/bin/env node
// Stamp oracle fixtures with the case contract they were recorded against.
//   node tools/harness-coexistence/stamp-oracle-fixtures.mjs <fixture> [...]
// Name ONLY the fixtures just re-recorded with this commit's runners: each is
// stamped with the current coexistence-cases.json. Every other fixture keeps
// the contract it was stamped with, so a fixture recorded against an older
// contract stays visibly stale in coexistence-oracle.test.mjs until it too is
// re-recorded. Stamping a fixture that was not re-recorded makes that check
// say something false.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const digest = text => 'sha256:' + createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const names = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(name => /^oracle-.*\.jsonl?$/.test(name) && name !== 'oracle-fixtures.json').sort();
const recorded = process.argv.slice(2);
if (recorded.length === 0 || recorded.some(name => !names.includes(name))) throw Error('Name the oracle fixtures you re-recorded: ' + names.join(', '));
const stampFile = new URL('./fixtures/oracle-fixtures.json', import.meta.url);
const previous = fs.existsSync(stampFile) ? JSON.parse(fs.readFileSync(stampFile, 'utf8')).fixtures ?? {} : {};
const cases = digest(read('./coexistence-cases.json'));
const fixtures = {};
for (const name of names) {
  if (recorded.includes(name)) fixtures[name] = { sha256: digest(read('./fixtures/' + name)), cases };
  else if (previous[name]?.cases !== undefined) fixtures[name] = { sha256: previous[name].sha256, cases: previous[name].cases };
  else throw Error(name + ' has no stamp: re-record it and name it here');
}
fs.writeFileSync(stampFile, JSON.stringify({ fixtures }, null, 2) + '\n');
console.log(JSON.stringify({ cases, fixtures }));
