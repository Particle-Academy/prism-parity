import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { validateCoexistence } from './coexistence-oracle.mjs';

// Recorded runner outputs, read as the oracle reads them. Recorded with the
// runners of this commit; re-record them with those runners whenever the case
// contract in coexistence-cases.json changes.
//   oracle-php-4208acc.jsonl  PHP harness 4208acc: a revoked call completes the child (known bad)
//   oracle-ts-4d7c69b.json    TS harness 4d7c69b: a host resume runs a revoked call (known bad)
//   oracle-php-af488c6.jsonl, oracle-ts-f94b4f1.json, oracle-py-cd57c79.json: fail closed (good)
const spec = JSON.parse(fs.readFileSync(new URL('./coexistence-cases.json', import.meta.url), 'utf8'));
const fixture = name => {
  const text = fs.readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8').trim();
  return name.endsWith('.jsonl') ? text.split(/\r?\n/).map(line => JSON.parse(line)) : JSON.parse(text);
};
const phpBad = fixture('oracle-php-4208acc.jsonl'), tsBad = fixture('oracle-ts-4d7c69b.json');
const phpGood = fixture('oracle-php-af488c6.jsonl'), tsGood = fixture('oracle-ts-f94b4f1.json'), pyGood = fixture('oracle-py-cd57c79.json');
const PHP_BAD = 'php: ORACLE FAIL php/order0: child call_revoked outcome must be failed, got completed (a revoked call must fail the child closed)';
const TS_BAD = 'ts: ORACLE FAIL ts/order0: a host resuming a parked child whose approved call was revoked must fail it closed (call_not_authorized, no further model request, no handler); got ';
const failure = reports => {
  try { validateCoexistence(spec, reports); } catch (error) { return error.message; }
  assert.fail('the oracle accepted a known-bad report');
};
const verdicts = message => message.split('\n').filter(line => /^(php|ts|py): ORACLE (PASS|FAIL)/.test(line));

test('a PHP failure still reports the TS and Py verdicts', () => {
  const message = failure({ php: phpBad, ts: tsGood, py: pyGood });
  const lines = verdicts(message);
  assert.equal(lines.length, 3, 'one verdict per language: ' + message);
  assert(lines[0].startsWith(PHP_BAD), lines[0]);
  assert.equal(lines[1], 'ts: ORACLE PASS');
  assert.equal(lines[2], 'py: ORACLE PASS');
});

test('the old PHP harness fails on its own verdict', () => {
  const lines = verdicts(failure({ php: phpBad, ts: tsGood, py: pyGood }));
  assert.deepEqual(lines.map(line => line.split(' ').slice(0, 3).join(' ')), ['php: ORACLE FAIL', 'ts: ORACLE PASS', 'py: ORACLE PASS']);
});

test('the pre-fix TS harness fails on its own verdict, past a passing PHP', () => {
  const lines = verdicts(failure({ php: phpGood, ts: tsBad, py: pyGood }));
  assert.equal(lines[0], 'php: ORACLE PASS');
  assert(lines[1].startsWith(TS_BAD), lines[1]);
  assert.equal(lines[2], 'py: ORACLE PASS');
});

test('every failing language is reported, not only the first', () => {
  const lines = verdicts(failure({ php: phpBad, ts: tsBad, py: tsBad }));
  assert(lines[0].startsWith(PHP_BAD), lines[0]);
  assert(lines[1].startsWith(TS_BAD), lines[1]);
  assert(lines[2].startsWith('py: ORACLE FAIL py/order0: a host resuming a parked child'), lines[2]);
});

test('a missing language report is a failing verdict, and the others are still judged', () => {
  const lines = verdicts(failure({ php: phpGood, ts: tsGood }));
  assert.deepEqual(lines.slice(0, 2), ['php: ORACLE PASS', 'ts: ORACLE PASS']);
  assert(lines[2].startsWith('py: ORACLE FAIL'), lines[2]);
});

// The fixtures are only evidence for the case contract they were recorded
// against. The sidecar names that contract's sha256 and each fixture's, line
// endings normalised; a changed cases file or fixture fails here until the
// fixtures are re-recorded with the runners and stamped again.
test('the fixtures were recorded against the current case contract', () => {
  const digest = text => 'sha256:' + createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
  const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
  const stamp = JSON.parse(read('./fixtures/oracle-fixtures.json'));
  assert.equal(stamp.cases, digest(read('./coexistence-cases.json')), 'coexistence-cases.json changed since the oracle fixtures were recorded: re-record them with the runners, then run node tools/harness-coexistence/stamp-oracle-fixtures.mjs');
  const names = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(name => /^oracle-.*\.jsonl?$/.test(name) && name !== 'oracle-fixtures.json').sort();
  assert.deepEqual(Object.keys(stamp.fixtures).sort(), names, 'every oracle fixture is stamped, and only those');
  for (const name of names) assert.equal(stamp.fixtures[name], digest(read('./fixtures/' + name)), name + ' changed since it was stamped');
});

test('the recorded heads that fail closed pass in every language', () => {
  const proof = validateCoexistence(spec, { php: phpGood, ts: tsGood, py: pyGood });
  assert.equal(proof.languages, 3);
  assert.equal(proof.skipped, 0);
});
