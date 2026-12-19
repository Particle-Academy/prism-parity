import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { threadRowsFailures } from './thread-rows/agreement.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8'));
const first = (document) => document.cases[0];

test('the harness-thread-rows corpus states its agreement truthfully', () => {
  assert.deepEqual(threadRowsFailures(fixture()), []);
});

for (const [name, mutate, pattern] of [
  ['agreement with a language unrecorded', (document) => { first(document).rows.py = null; }, /agrees is true but py is not recorded/],
  ['agreement with a language missing', (document) => { delete first(document).rows.ts; }, /agrees is true but ts is not recorded/],
  ['agreement over rows that differ', (document) => { first(document).rows.ts = `${first(document).rows.php} `; }, /agrees is true but ts differs from php/],
  ['disagreement over rows that are all recorded and equal', (document) => { first(document).agrees = false; }, /agrees is false but every language recorded the same rows/],
  ['an agreement that is not a boolean', (document) => { first(document).agrees = 'yes'; }, /agrees must be true or false/],
]) test(`harness-thread-rows agreement rejects ${name}`, () => {
  const document = fixture(); mutate(document); assert.match(threadRowsFailures(document).join('\n'), pattern);
});
