import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { validateCoexistence } from './coexistence-oracle.mjs';

// Recorded runner outputs, read as the oracle reads them:
//   oracle-php-4208acc.jsonl  PHP harness 4208acc: a revoked call completes the child (known bad)
//   oracle-ts-4d7c69b.json    TS harness 4d7c69b: a host resume runs a revoked call (known bad)
//   oracle-php-f8106a3.jsonl, oracle-ts-f94b4f1.json, oracle-py-cd57c79.json: fail closed (good)
// A fixture is only evidence for the case contract it was recorded against.
// fixtures/oracle-fixtures.json stamps each one with its own sha256 and the
// sha256 of the coexistence-cases.json it was recorded against, line endings
// normalised. A fixture recorded against an older contract fails every test
// that reads it, until it is re-recorded with the runners and stamped again
// (stamp-oracle-fixtures.mjs <fixture>).
const digest = text => 'sha256:' + createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const spec = JSON.parse(read('./coexistence-cases.json'));
const cases = digest(read('./coexistence-cases.json'));
const stamps = () => JSON.parse(read('./fixtures/oracle-fixtures.json')).fixtures;
const fixture = name => {
  const text = read('./fixtures/' + name);
  const stamp = stamps()[name];
  assert.equal(stamp?.sha256, digest(text), name + ' changed since it was stamped');
  assert.equal(stamp?.cases, cases, `${name} was recorded against an older coexistence-cases.json: re-record it with the runners, then run node tools/harness-coexistence/stamp-oracle-fixtures.mjs ${name}`);
  const trimmed = text.trim();
  return name.endsWith('.jsonl') ? trimmed.split(/\r?\n/).map(line => JSON.parse(line)) : JSON.parse(trimmed);
};
const phpBad = () => fixture('oracle-php-4208acc.jsonl'), tsBad = () => fixture('oracle-ts-4d7c69b.json');
const phpGood = () => fixture('oracle-php-f8106a3.jsonl'), tsGood = () => fixture('oracle-ts-f94b4f1.json'), pyGood = () => fixture('oracle-py-cd57c79.json');
const PHP_BAD = 'php: ORACLE FAIL php/order0: child call_revoked outcome must be failed, got completed (a revoked call must fail the child closed)';
const TS_BAD = 'ts: ORACLE FAIL ts/order0: a host resuming a parked child whose approved call was revoked must fail it closed (call_not_authorized, no further model request, no handler); got ';
const failure = reports => {
  try { validateCoexistence(spec, reports); } catch (error) { return error.message; }
  assert.fail('the oracle accepted a known-bad report');
};
const verdicts = message => message.split('\n').filter(line => /^(php|ts|py): ORACLE (PASS|FAIL)/.test(line));

test('a PHP failure still reports the TS and Py verdicts', () => {
  const message = failure({ php: phpBad(), ts: tsGood(), py: pyGood() });
  const lines = verdicts(message);
  assert.equal(lines.length, 3, 'one verdict per language: ' + message);
  assert(lines[0].startsWith(PHP_BAD), lines[0]);
  assert.equal(lines[1], 'ts: ORACLE PASS');
  assert.equal(lines[2], 'py: ORACLE PASS');
});

test('the old PHP harness fails on its own verdict', () => {
  const lines = verdicts(failure({ php: phpBad(), ts: tsGood(), py: pyGood() }));
  assert.deepEqual(lines.map(line => line.split(' ').slice(0, 3).join(' ')), ['php: ORACLE FAIL', 'ts: ORACLE PASS', 'py: ORACLE PASS']);
});

test('the pre-fix TS harness fails on its own verdict, past a passing PHP', () => {
  const lines = verdicts(failure({ php: phpGood(), ts: tsBad(), py: pyGood() }));
  assert.equal(lines[0], 'php: ORACLE PASS');
  assert(lines[1].startsWith(TS_BAD), lines[1]);
  assert.equal(lines[2], 'py: ORACLE PASS');
});

test('every failing language is reported, not only the first', () => {
  const lines = verdicts(failure({ php: phpBad(), ts: tsBad(), py: tsBad() }));
  assert(lines[0].startsWith(PHP_BAD), lines[0]);
  assert(lines[1].startsWith(TS_BAD), lines[1]);
  assert(lines[2].startsWith('py: ORACLE FAIL py/order0: a host resuming a parked child'), lines[2]);
});

test('a missing language report is a failing verdict, and the others are still judged', () => {
  const lines = verdicts(failure({ php: phpGood(), ts: tsGood() }));
  assert.deepEqual(lines.slice(0, 2), ['php: ORACLE PASS', 'ts: ORACLE PASS']);
  assert(lines[2].startsWith('py: ORACLE FAIL'), lines[2]);
});

test('every oracle fixture is stamped, unchanged, and recorded against the current case contract', () => {
  const names = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(name => /^oracle-.*\.jsonl?$/.test(name) && name !== 'oracle-fixtures.json').sort();
  assert.deepEqual(Object.keys(stamps()).sort(), names, 'every oracle fixture is stamped, and only those');
  const stale = names.filter(name => stamps()[name]?.cases !== cases);
  assert.deepEqual(stale, [], `recorded against an older coexistence-cases.json: ${stale.join(', ')}; re-record them with the runners, then run node tools/harness-coexistence/stamp-oracle-fixtures.mjs ${stale.join(' ')}`);
  for (const name of names) assert.equal(stamps()[name].sha256, digest(read('./fixtures/' + name)), name + ' changed since it was stamped');
});

test('the recorded heads that fail closed pass in every language', () => {
  const proof = validateCoexistence(spec, { php: phpGood(), ts: tsGood(), py: pyGood() });
  assert.equal(proof.languages, 3);
  assert.equal(proof.skipped, 0);
});
