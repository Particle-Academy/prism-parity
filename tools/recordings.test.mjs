import assert from 'node:assert/strict';
import test from 'node:test';
import { recordingFailures } from './verify-recording.mjs';
import { copyFailures } from './vendored-copies.mjs';

const SHA = 'a'.repeat(40);
const committed = { language: 'ts', recorder: 'r', repo: 'org/ts', sha: SHA, rows: { 'r-1': '[1]', 'r-2': '[2]' } };

test('a recording is reproduced only by the build it names, row for row', () => {
  assert.deepEqual(recordingFailures(committed, { 'r-1': '[1]', 'r-2': '[2]' }, SHA), []);
  assert.deepEqual(recordingFailures(committed, { ...committed, rows: { 'r-1': '[1]', 'r-2': '[2]' } }, SHA), []);
  assert.deepEqual(recordingFailures(committed, { 'r-1': '[1]', 'r-2': '[2]' }, 'b'.repeat(40)), [`the checkout is at ${'b'.repeat(40)}; the artifact names ${SHA}`]);
  assert.deepEqual(recordingFailures(committed, { 'r-1': '[1]', 'r-2': '[2 ]' }, SHA), ['r-2: this build produces different bytes']);
  assert.deepEqual(recordingFailures(committed, { 'r-1': '[1]' }, SHA), ['r-2: not produced by this build']);
  assert.deepEqual(recordingFailures(committed, { 'r-1': '[1]', 'r-2': '[2]', 'r-3': '[3]' }, SHA), ['r-3: produced by this build and missing from the artifact']);
  assert.deepEqual(recordingFailures({ ...committed, rows: {} }, {}, SHA), ['the committed artifact records no rows']);
  assert.match(recordingFailures(committed, { ...committed, language: 'py' }, SHA).join('\n'), /the fresh recording is py/);
});

test('a vendored copy is the suite, or says how it is not', () => {
  const suite = `${JSON.stringify({ suite: 's', cases: [{ id: 'c-1', rows: 1 }, { id: 'c-2', rows: 2 }] }, null, 2)}\n`;
  assert.deepEqual(copyFailures(suite, suite), []);
  assert.deepEqual(copyFailures(suite, suite.replaceAll('\n', '\r\n')), []);
  const stale = `${JSON.stringify({ suite: 's', cases: [{ id: 'c-1', rows: 9 }] }, null, 2)}\n`;
  assert.deepEqual(copyFailures(suite, stale), ['missing 1 case(s): c-2', '1 case(s) differ: c-1']);
  assert.deepEqual(copyFailures(suite, suite.trimEnd()), ['the bytes differ outside the cases']);
  assert.deepEqual(copyFailures(suite, 'nope'), ['the copy is not the suite, and is not JSON']);
});
