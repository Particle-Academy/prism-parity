import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { normalizeLegacyReport, VOLATILE_INDEX_FIELDS } from './legacy-report.mjs';

// Two real legacy-runner reports from two runs against the same TS runtime.
const run = n => JSON.parse(fs.readFileSync(new URL(`./fixtures/legacy-report-main-run-${n}.json`, import.meta.url), 'utf8'));
const indexName = report => Object.keys(report.files).find(name => name.endsWith('.index.json'));
const decode = (report, name) => JSON.parse(Buffer.from(report.files[name], 'base64').toString('utf8'));
const encode = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

test('two runs against the same runtime differ raw but compare equal once normalised', () => {
  const [first, second] = [run(1), run(2)];
  assert.notDeepEqual(first, second, 'the fixtures must carry a real volatile difference');
  assert.deepEqual(normalizeLegacyReport(first, 'ts'), normalizeLegacyReport(second, 'ts'));
});

test('only the stat fields and the verified checksum of an index sidecar are normalised', () => {
  const report = run(1), name = indexName(report), normalised = decode(normalizeLegacyReport(report, 'ts'), name);
  for (const key of VOLATILE_INDEX_FIELDS) assert.equal(normalised[key], '<volatile>', key);
  const original = decode(report, name);
  for (const key of Object.keys(original).filter(key => !VOLATILE_INDEX_FIELDS.includes(key) && key !== 'checksum')) assert.deepEqual(normalised[key], original[key], key);
  for (const file of Object.keys(report.files).filter(file => file !== name)) assert.equal(normalizeLegacyReport(report, 'ts').files[file], report.files[file], file);
});

test('the sidecar checksum is verified against its fields, not blanked', () => {
  const report = run(1), name = indexName(report);
  assert.equal(decode(normalizeLegacyReport(report, 'ts'), name).checksum, '<volatile:verified>');
  const forged = structuredClone(report), index = decode(forged, name);
  index.mtimeMs += 1; // the checksum no longer matches the recorded stat
  forged.files[name] = encode(index);
  assert.equal(decode(normalizeLegacyReport(forged, 'ts'), name).checksum, decode(report, name).checksum, 'an unverified checksum stays raw');
  assert.notDeepEqual(normalizeLegacyReport(forged, 'ts'), normalizeLegacyReport(report, 'ts'));
});

test('a real content difference is still caught', () => {
  const base = run(1), name = indexName(base);
  const variants = {
    'index checksum': report => { const index = decode(report, name); index.checksum = '0'.repeat(64); report.files[name] = encode(index); },
    'index size': report => { const index = decode(report, name); index.size += 1; report.files[name] = encode(index); },
    'index field added': report => { const index = decode(report, name); index.extra = 1; report.files[name] = encode(index); },
    'session file bytes': report => { const other = Object.keys(report.files).find(file => !file.endsWith('.index.json')); report.files[other] = Buffer.from('changed').toString('base64'); },
    'file missing': report => { delete report.files[Object.keys(report.files)[0]]; },
    'recorded request': report => { report.requests[0] = report.requests[0].replace('Frozen instructions', 'Frozen instructionz'); },
    'session key': report => { report.session_key += 'x'; },
  };
  for (const [label, mutate] of Object.entries(variants)) {
    const changed = structuredClone(base);
    mutate(changed);
    assert.notDeepEqual(normalizeLegacyReport(changed, 'ts'), normalizeLegacyReport(base, 'ts'), label);
  }
});

test('Python hex reports use the same rule', () => {
  const index = { version: 1, size: 3, mtimeMs: 1, ctimeMs: 2, ino: 3, dev: 4, count: 1 };
  const report = files => ({ requests: [], files });
  const hex = value => Buffer.from(JSON.stringify(value), 'utf8').toString('hex');
  const a = report({ 'x.jsonl.index.json': hex(index), 'x.json': hex({ a: 1 }) });
  const b = report({ 'x.jsonl.index.json': hex({ ...index, mtimeMs: 9, ino: 8 }), 'x.json': hex({ a: 1 }) });
  const c = report({ 'x.jsonl.index.json': hex(index), 'x.json': hex({ a: 2 }) });
  assert.deepEqual(normalizeLegacyReport(a, 'py'), normalizeLegacyReport(b, 'py'));
  assert.notDeepEqual(normalizeLegacyReport(a, 'py'), normalizeLegacyReport(c, 'py'));
});

test('an unknown language or a malformed sidecar fails', () => {
  assert.throws(() => normalizeLegacyReport(run(1), 'rb'), /Unknown legacy report language/);
  assert.throws(() => normalizeLegacyReport({ files: { 'a.index.json': Buffer.from('[1]').toString('base64') } }, 'ts'), /not a JSON object/);
});
