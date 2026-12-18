import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '@particle-academy/fancy-schema';
import { EXPECTED_ONLY, authoredColumnFailures } from './authored-columns.mjs';

const check = compile(JSON.parse(readFileSync(new URL('../schema/cases.schema.json', import.meta.url), 'utf8')));
const fixture = (suite) => JSON.parse(readFileSync(new URL(`../suites/${suite}/cases.json`, import.meta.url), 'utf8'));

for (const suite of EXPECTED_ONLY) {
  test(`${suite} carries expected only, and fits the schema`, () => {
    const document = fixture(suite);
    assert.deepEqual(authoredColumnFailures(document), []);
    assert.equal(check(document).valid, true);
    for (const row of document.cases) assert.ok(row.expected !== undefined, `${row.id} has an expectation`);
  });

  for (const [column, value] of [['result', (row) => ({ php: row.expected, ts: row.expected, py: row.expected })], ['agrees', () => true]]) {
    test(`${suite} refuses an authored ${column} column, in the schema and in the validator`, () => {
      const document = fixture(suite);
      document.cases[0][column] = value(document.cases[0]);
      assert.equal(check(document).valid, false);
      assert.match(authoredColumnFailures(document).join('\n'), new RegExp(`the ${column} column is refused: no recorded run backs it`));
    });
  }
}
