import assert from 'node:assert/strict';
import test from 'node:test';
import { ledgerEntry, provenanceFailures } from './row-provenance.mjs';

const SHA_TS = 'a'.repeat(40);
const SHA_PY = 'b'.repeat(40);
const SHA_PHP = 'c'.repeat(40);
const ROW = '[{"type":"user","content":"Go"}]';
const path = (language, sha) => `recordings/demo/${language}-${sha}.json`;
const artifact = (language, sha, rows) => ({ language, recorder: `${language} recorder`, repo: `org/${language}`, sha, rows });

function world() {
  const document = { cases: [{ id: 'r-1', agrees: true, rows: { php: ROW, ts: ROW, py: ROW } }] };
  const files = {
    [path('php', SHA_PHP)]: artifact('php', SHA_PHP, { 'r-1': ROW }),
    [path('ts', SHA_TS)]: artifact('ts', SHA_TS, { 'r-1': ROW }),
    [path('py', SHA_PY)]: artifact('py', SHA_PY, { 'r-1': ROW }),
  };
  const ledger = { rows: { 'r-1': { php: ledgerEntry(path('php', SHA_PHP), ROW), ts: ledgerEntry(path('ts', SHA_TS), ROW), py: ledgerEntry(path('py', SHA_PY), ROW) } } };
  return { document, files, ledger };
}
const run = ({ document, files, ledger }) => provenanceFailures('demo', document, ledger, file => files[file] ?? null);

test('a row recorded in every language, byte-identical, agrees', () => {
  assert.deepEqual(run(world()), []);
});

test('the incident: a copied value with no recording behind it fails, however consistent the row looks', () => {
  const copied = world();
  // The copy: ts and py hold php's bytes and claim to agree, with no recording.
  delete copied.ledger.rows['r-1'].ts;
  delete copied.ledger.rows['r-1'].py;
  assert.deepEqual(run(copied), ['r-1/ts: no provenance for this value', 'r-1/py: no provenance for this value', 'r-1: agrees is true, and not every language is recorded']);
  // Claiming a recording that recorded something else is caught too.
  const claimed = world();
  claimed.files[path('ts', SHA_TS)].rows['r-1'] = '[{"type":"user","content":"Go","additional_content":[]}]';
  assert.match(run(claimed).join('\n'), /r-1\/ts: the value is not what recordings\/demo\/ts-a{40}\.json recorded/);
});

test('a recording must be committed, named by language and sha, and say what produced it', () => {
  const missing = world();
  delete missing.files[path('py', SHA_PY)];
  assert.match(run(missing).join('\n'), /r-1\/py: the recording recordings\/demo\/py-b{40}\.json is not committed/);
  const misnamed = world();
  misnamed.ledger.rows['r-1'].ts = ledgerEntry('recordings/demo/ts-latest.json', ROW);
  assert.match(run(misnamed).join('\n'), /r-1\/ts: the recording must be recordings\/demo\/ts-<40-hex sha>\.json/);
  const crossed = world();
  crossed.ledger.rows['r-1'].ts = ledgerEntry(path('py', SHA_PY), ROW);
  assert.match(run(crossed).join('\n'), /r-1\/ts: the recording must be recordings\/demo\/ts-/);
  const anonymous = world();
  delete anonymous.files[path('ts', SHA_TS)].recorder;
  assert.match(run(anonymous).join('\n'), /r-1\/ts: .* must name its language \(ts\), the recorder, the repo and the sha/);
  const wrongSha = world();
  wrongSha.files[path('ts', SHA_TS)].sha = 'd'.repeat(40);
  assert.match(run(wrongSha).join('\n'), /r-1\/ts: .* must name its language/);
});

test('the ledger digest must be the value\'s', () => {
  const stale = world();
  stale.ledger.rows['r-1'].php.sha256 = '0'.repeat(64);
  assert.deepEqual(run(stale), ['r-1/php: the value\'s sha256 is not the one the ledger records', 'r-1: agrees is true, and not every language is recorded']);
});

test('an unrecorded value is null and says so, and its row cannot agree', () => {
  const pending = world();
  pending.document.cases[0].rows.py = null;
  pending.ledger.rows['r-1'].py = { unrecorded: true };
  assert.deepEqual(run(pending), ['r-1: agrees is true, and not every language is recorded']);
  pending.document.cases[0].agrees = false;
  assert.deepEqual(run(pending), []);
  const silent = world();
  silent.document.cases[0].rows.py = null;
  silent.document.cases[0].agrees = false;
  assert.deepEqual(run(silent), ['r-1/py: a null value must be marked unrecorded']);
  const contradiction = world();
  contradiction.ledger.rows['r-1'].ts = { unrecorded: true };
  assert.match(run(contradiction).join('\n'), /r-1\/ts: marked unrecorded, but the row holds a value/);
});

test('only php may be a pinned expectation, it says what produced it, and its row cannot agree', () => {
  const pinned = world();
  pinned.ledger.rows['r-1'].php = { expected: 'the replay before the change, with the pinned form applied' };
  pinned.document.cases[0].agrees = false;
  assert.deepEqual(run(pinned), []);
  pinned.document.cases[0].agrees = true;
  assert.deepEqual(run(pinned), ['r-1: agrees is true, and not every language is recorded']);
  const portPinned = world();
  portPinned.ledger.rows['r-1'].ts = { expected: 'copied from php' };
  assert.match(run(portPinned).join('\n'), /r-1\/ts: only php may hold a pinned expectation/);
  const blank = world();
  blank.ledger.rows['r-1'].php = { expected: ' ' };
  blank.document.cases[0].agrees = false;
  assert.deepEqual(run(blank), ['r-1/php: a pinned expectation says what produced it']);
});

test('a fully recorded row says agrees exactly when the values are byte-identical', () => {
  const differ = world();
  const tsRow = '[{"type":"user","content":"Go"} ]';
  differ.document.cases[0].rows.ts = tsRow;
  differ.files[path('ts', SHA_TS)].rows['r-1'] = tsRow;
  differ.ledger.rows['r-1'].ts = ledgerEntry(path('ts', SHA_TS), tsRow);
  assert.deepEqual(run(differ), ['r-1: agrees is true, and the recorded values are not byte-identical']);
  differ.document.cases[0].agrees = false;
  assert.deepEqual(run(differ), []);
  const modest = world();
  modest.document.cases[0].agrees = false;
  assert.deepEqual(run(modest), ['r-1: agrees is false, and the recorded values are byte-identical']);
});

test('every case has provenance, and the ledger names no case the corpus lacks', () => {
  const extra = world();
  extra.document.cases.push({ id: 'r-2', agrees: false, rows: { php: ROW, ts: null, py: null } });
  assert.deepEqual(run(extra), ['r-2: no provenance']);
  const orphan = world();
  orphan.ledger.rows['r-9'] = orphan.ledger.rows['r-1'];
  assert.deepEqual(run(orphan), ['r-9: provenance for a case the corpus does not have']);
});
