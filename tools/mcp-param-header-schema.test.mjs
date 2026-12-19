import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { compile } from '@particle-academy/fancy-schema';
import { expectedFor, mcpParamHeaderFailures, observeOutcome } from './mcp-param-header/contract.mjs';
import { gates } from './gate-contracts.mjs';
import { requireVerdict } from './alignment-contracts.mjs';
import { buildDocument } from './mcp-param-header/import-vectors.mjs';

const check = compile(JSON.parse(readFileSync(new URL('../schema/cases.schema.json', import.meta.url), 'utf8')));
const recorded = () => JSON.parse(readFileSync(new URL('../suites/mcp-param-header/cases.json', import.meta.url), 'utf8'));

// A small document of every row shape, independent of the recorded corpus, so
// the schema and contract controls below hold whatever the corpus holds.
const every = (outcome) => ({ php: outcome, ts: outcome, py: outcome });
const fixture = () => ({
  suite: 'mcp-param-header',
  schema_version: 1,
  corpus_version: '0.0.0',
  cases: [
    { id: 'mph-0001', title: 'plain', since: '0.0.0', notes: 'A plain printable value is placed in the header as written.',
      given: { kind: 'mirror', type: 'string', value_json: '"eu-west"' },
      prediction: { header: 'eu-west' }, result: every({ header: 'eu-west' }), agrees: true },
    { id: 'mph-0002', title: 'line break', since: '0.0.0', notes: 'Hostile: a line break travels encoded.',
      given: { kind: 'mirror', type: 'string', value_json: '"a\\r\\nX-Other: 1"' },
      prediction: { header: '=?base64?YQ0KWC1PdGhlcjogMQ==?=' }, result: every({ header: '=?base64?YQ0KWC1PdGhlcjogMQ==?=' }), agrees: true },
    { id: 'mph-0003', title: 'wrong type', since: '0.0.0', notes: 'Hostile: a string where an integer is declared is refused.',
      given: { kind: 'mirror', type: 'integer', value_json: '"42"' },
      prediction: { refused: 'mirrored_parameter_refused' }, result: every({ refused: 'mirrored_parameter_refused' }), agrees: true },
    { id: 'mph-0004', title: 'per language', since: '0.0.0', notes: 'A whole number written with a fraction.',
      given: { kind: 'mirror', type: 'integer', value_json: '3.0' },
      prediction_by_language: { php: { header: '3' }, ts: { header: '3' }, py: { refused: 'mirrored_parameter_refused' } },
      divergence: 'Each language reads the JSON text with its own decoder.',
      result: { php: { header: '3' }, ts: { header: '3' }, py: { refused: 'mirrored_parameter_refused' } }, agrees: false },
  ],
});

test('parameter header gate rejects zero work, drift, missing predictions and failed exits', () => {
  const valid = 'mcp-param-header ts: 27 executed; 0 changed; predictions and check passed.';
  assert.doesNotThrow(() => requireVerdict('mcpParamHeader', { status: 0, stdout: valid }, gates.mcpParamHeader));
  for (const stdout of ['', valid.replace('27 executed', '0 executed'), valid.replace('0 changed', '1 changed'), valid.replace('predictions and ', '')]) {
    assert.throws(() => requireVerdict('mcpParamHeader', { status: 0, stdout }, gates.mcpParamHeader), /missing.*verdict/);
  }
  assert.throws(() => requireVerdict('mcpParamHeader', { status: 1, stdout: valid }, gates.mcpParamHeader), /exit/);
});

test('the control fixture satisfies the schema and the contract', () => {
  assert.equal(check(fixture()).valid, true);
  assert.deepEqual(mcpParamHeaderFailures(fixture()), []);
});

test('the recorded corpus satisfies the schema and its predictions', () => {
  assert.equal(check(recorded()).valid, true);
  assert.deepEqual(mcpParamHeaderFailures(recorded()), []);
});

for (const [name, mutate] of [
  ['no cases', (d) => { d.cases = []; }],
  ['missing PHP column', (d) => { delete d.cases[0].result.php; }],
  ['foreign language', (d) => { d.cases[0].result.ruby = null; }],
  ['unknown operation', (d) => { d.cases[0].given.kind = 'body'; }],
  ['an unknown schema type', (d) => { d.cases[0].given.type = 'number'; }],
  ['an argument given as a value rather than JSON text', (d) => { d.cases[0].given.value_json = 42; }],
  ['an outcome with both a header and a refusal', (d) => { d.cases[0].prediction = { header: 'x', refused: 'mirrored_parameter_refused' }; }],
  ['a per-language prediction missing a language', (d) => { delete d.cases[3].prediction_by_language.py; }],
  ['an extra observation field', (d) => { d.cases[0].result.ts = { header: 'eu-west', raw: 'private' }; }],
  ['a case without a reason', (d) => { d.cases[0].notes = ''; }],
  ['a malformed identity', (d) => { d.cases[0].id = 'mp-0001'; }],
]) test(`parameter header schema refuses ${name}`, () => {
  const document = fixture(); mutate(document); assert.equal(check(document).valid, false);
});

for (const [name, mutate, pattern] of [
  ['a row with both prediction forms', (d) => { d.cases[0].prediction_by_language = d.cases[3].prediction_by_language; }, /exactly one of/],
  ['a row with neither prediction form', (d) => { delete d.cases[0].prediction; }, /exactly one of/],
  ['a per-language prediction with no divergence note', (d) => { delete d.cases[3].divergence; }, /divergence note/],
  ['a per-language prediction that is the same everywhere', (d) => { d.cases[3].prediction_by_language.py = { header: '3' }; d.cases[3].result.py = { header: '3' }; d.cases[3].agrees = true; }, /belongs in prediction/],
  ['a divergence note on a shared prediction', (d) => { d.cases[0].divergence = 'no'; }, /belongs only on a per-language/],
  ['argument text that is not JSON', (d) => { d.cases[0].given.value_json = '{'; }, /not JSON text/],
  ['forged agreement over native drift', (d) => { d.cases[1].result.py = { header: 'a\r\nX-Other: 1' }; }, /agreement differs/],
]) test(`parameter header contract refuses ${name}`, () => {
  const document = fixture(); mutate(document); assert.match(mcpParamHeaderFailures(document).join('\n'), pattern);
});

test('three languages agreeing on a raw line break fail the prediction', () => {
  const document = fixture();
  for (const language of ['php', 'ts', 'py']) document.cases[1].result[language] = { header: 'a\r\nX-Other: 1' };
  assert.match(mcpParamHeaderFailures(document).join('\n'), /mph-0002\/php: prediction failed/);
});

test('three languages agreeing to coerce a wrongly typed value fail the prediction', () => {
  const document = fixture();
  for (const language of ['php', 'ts', 'py']) document.cases[2].result[language] = { header: '42' };
  assert.match(mcpParamHeaderFailures(document).join('\n'), /mph-0003\/ts: prediction failed/);
});

test('each language is held to its own expectation on a per-language row', () => {
  const document = fixture();
  assert.deepEqual(expectedFor(document.cases[3], 'py'), { refused: 'mirrored_parameter_refused' });
  document.cases[3].result.py = { header: '3' };
  document.cases[3].agrees = true;
  assert.match(mcpParamHeaderFailures(document).join('\n'), /mph-0004\/py: prediction failed/);
});

test('the normaliser keeps a header or a refusal and turns anything else into a failing outcome', () => {
  assert.deepEqual(observeOutcome({ header: 'x' }), { header: 'x' });
  assert.deepEqual(observeOutcome({ header: null }), { header: null });
  assert.deepEqual(observeOutcome({ refused: 'mirrored_parameter_refused' }), { refused: 'mirrored_parameter_refused' });
  assert.deepEqual(observeOutcome({ error: 'TypeError: boom' }), { unexpected: 'TypeError: boom' });
  assert.deepEqual(observeOutcome(undefined), { unexpected: 'no outcome' });
});

// The predictions are the reference's vectors, so the corpus must still BE
// their import: a prediction, note or input edited in cases.json alone, or a
// vectors.json changed without a re-import, fails here. Only the recorded
// columns are left to the runners.
test('the corpus is the import of the committed vectors, row for row', () => {
  const corpus = recorded();
  const sha256 = /from vectors sha256 ([0-9a-f]{64})$/.exec(corpus.generated_by)?.[1];
  assert.ok(sha256, 'generated_by names no vectors sha256');
  const imported = buildDocument(readFileSync(new URL('./mcp-param-header/vectors.json', import.meta.url)), sha256, corpus.corpus_version);
  const withoutColumns = (document) => ({ ...document, cases: document.cases.map(({ result, agrees, ...row }) => row) });
  assert.deepEqual(withoutColumns(corpus), withoutColumns(imported));
});

// A per-language note is a claim about every language, so the importer must
// refuse to write one its outcomes do not support rather than pick the nearest.
const perLanguageRow = (outcomes, valueText = '9007199254740993') => {
  // Written as text: a JavaScript number cannot hold 2^53+1, and the importer reads the source text.
  const bytes = Buffer.from(`{"rows":[{"type":"integer","value":${valueText},"note":"differs by language","outcomes":${JSON.stringify(outcomes)}}]}`);
  return () => buildDocument(bytes, createHash('sha256').update(bytes).digest('hex'), '0.0.0').cases[0].notes;
};
test('the importer refuses a per-language note its outcomes do not support', () => {
  // One language sends the number as written, so "no language sends it as written" would be false.
  assert.throws(perLanguageRow({ php: { header: '9007199254740993' }, ts: { refused: 'mirrored_parameter_refused' }, py: { header: '9007199254740992' } }), /note/);
  // One language sends no header without refusing, so "refuses" would be false.
  assert.throws(perLanguageRow({ php: { header: '9007199254740993' }, ts: { header: null }, py: { header: '9007199254740993' } }), /note/);
  assert.match(perLanguageRow({ php: { header: '9007199254740993' }, ts: { refused: 'mirrored_parameter_refused' }, py: { header: '9007199254740993' } })(), /^Boundary: /);
  assert.match(perLanguageRow({ php: { header: '9007199254740992' }, ts: { refused: 'mirrored_parameter_refused' }, py: { header: '9007199254740992' } }, '9007199254740993.0')(), /^Hostile: /);
});
test('a per-language note is refused when its magnitude or rounding clause is false', () => {
  const refused = { refused: 'mirrored_parameter_refused' };
  // Boundary says "at or beyond 2^53": a small integer is not one.
  assert.throws(perLanguageRow({ php: { header: '5' }, ts: refused, py: { header: '5' } }, '5'), /note/);
  // Hostile says the DECODER rounded: an integer literal is held exactly by PHP and Python, so a changed header is not the decoder's doing.
  assert.throws(perLanguageRow({ php: { header: '9007199254740992' }, ts: refused, py: { header: '9007199254740992' } }), /note/);
  // Hostile says a language sends the decoded number: 1 is not what 9007199254740993.0 decodes to.
  assert.throws(perLanguageRow({ php: { header: '1' }, ts: refused, py: { header: '1' } }, '9007199254740993.0'), /note/);
  // A float literal the decoder holds exactly is not rounded, so a changed header is not a decoder effect.
  assert.throws(perLanguageRow({ php: { header: '6' }, ts: refused, py: { header: '6' } }, '5.0'), /note/);
  assert.match(perLanguageRow({ php: { header: '9007199254740992' }, ts: refused, py: { header: '9007199254740992' } }, '9007199254740993.0')(), /^Hostile: /);
});
test('a per-language note is refused when a language refuses a value within its own limit', () => {
  const refused = { refused: 'mirrored_parameter_refused' };
  // PHP holds the integer literal 2^53+1 exactly, as an int, so its refusal is not a limit.
  assert.throws(perLanguageRow({ php: refused, ts: refused, py: { header: '9007199254740993' } }), /note/);
  // Python holds every integer exactly, so refusing one is never a limit.
  assert.throws(perLanguageRow({ php: { header: '9007199254740993' }, ts: refused, py: refused }), /note/);
});

// Every clause of each per-language note, in order, with the vectors that
// make it false and must stop the import. The note text must be exactly these
// clauses and joining words in this order, so a clause added, dropped or moved
// in a template fails here. A vector is false in its own clause; where it is
// also false in another, `also` says which. Two Hostile clauses cannot be made
// false alone: once the value is rounded, sending the decoded number implies not
// sending the written one, and sending the written number implies not sending
// the decoded one.
const R = { refused: 'mirrored_parameter_refused' };
const h = (header) => ({ header });
const v = (value, outcomes, also = []) => ({ value, outcomes, also });
const NOTES = {
  Hostile: {
    example: v('9007199254740993.0', { php: h('9007199254740992'), ts: R, py: h('9007199254740992') }),
    template: [
      'Hostile:',
      ['a number literal the JSON decoder rounds before the client sees it', [
        v('9007199254740993', { php: h('9007199254740992'), ts: R, py: h('9007199254740992') }, ['a language sends the decoded number']),
        v('5.0', { php: h('6'), ts: R, py: h('6') }, ['a language sends the decoded number', 'refuses it as beyond its own exact-integer limit']),
      ]],
      ', so',
      ['no language sends it as written', [
        v('9007199254740993.0', { php: h('9007199254740993'), ts: R, py: h('9007199254740992') }, ['a language sends the decoded number']),
      ]],
      ':',
      ['a language sends the decoded number', [
        v('9007199254740993.0', { php: h('1'), ts: R, py: h('1') }),
      ]],
      'or',
      ['refuses it as beyond its own exact-integer limit', [
        v('9007199254740993.0', { php: h('9007199254740992'), ts: R, py: R }),
        v('9007199254740993.0', { php: h('9007199254740992'), ts: h(null), py: h('9007199254740992') }),
      ]],
      '.',
    ],
  },
  Boundary: {
    example: v('9007199254740993', { php: h('9007199254740993'), ts: R, py: h('9007199254740993') }),
    template: [
      'Boundary:',
      ['an integer at or beyond 2^53', [
        v('5', { php: h('5'), ts: h('5'), py: h('5') }),
        v('9007199254740991', { php: h('9007199254740991'), ts: h('9007199254740991'), py: h('9007199254740991') }),
        v('5', { php: h('5'), ts: R, py: h('5') }, ['refuses one beyond its own exact-integer limit']),
      ]],
      '.',
      ['Each language either sends the number its JSON decoder produced', [
        v('9007199254740993.0', { php: h('9007199254740993'), ts: R, py: h('9007199254740993') }, ['here the number as written']),
        v('-9007199254740993.0', { php: h('-9007199254740993'), ts: R, py: h('-9007199254740993') }, ['here the number as written']),
      ]],
      ',',
      ['here the number as written', [
        v('9007199254740993', { php: h('9007199254740993'), ts: R, py: h('9007199254740992') }, ['Each language either sends the number its JSON decoder produced']),
      ]],
      ', or',
      ['refuses one beyond its own exact-integer limit', [
        v('9007199254740993', { php: R, ts: R, py: h('9007199254740993') }),
        v('9007199254740993', { php: h('9007199254740993'), ts: R, py: R }),
        v('9007199254740993', { php: h('9007199254740993'), ts: h(null), py: h('9007199254740993') }),
        // An integer whose double is beyond 2^53: PHP and Python hold it as an
        // integer, so judging it by their float rule would call this a limit.
        v('9007199254740995', { php: h('9007199254740995'), ts: R, py: R }),
        v('9007199254740995', { php: R, ts: R, py: h('9007199254740995') }),
      ]],
      '.',
    ],
  },
};
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const [kind, note] of Object.entries(NOTES)) {
  test(`every clause of the ${kind} note is checked and has a must-throw case`, () => {
    const text = perLanguageRow(note.example.outcomes, note.example.value)();
    const parts = note.template.map((part) => (typeof part === 'string' ? part : part[0]));
    const exact = new RegExp(`^${parts.map(escapeRegExp).join('\\s*')}$`);
    assert.match(text, exact, `${kind} note is not exactly its enumerated clauses in order: ${text}`);
    const clauses = note.template.filter((part) => typeof part !== 'string');
    const named = new Set(clauses.map(([clause]) => clause));
    for (const [clause, vectors] of clauses) {
      assert.ok(vectors.length > 0, `${kind}: no must-throw case for: ${clause}`);
      for (const vector of vectors) {
        for (const other of vector.also) assert.ok(named.has(other), `${kind}: unknown clause in also: ${other}`);
        assert.throws(perLanguageRow(vector.outcomes, vector.value), /note/, `${kind}: '${clause}' not checked for ${vector.value} ${JSON.stringify(vector.outcomes)}`);
      }
    }
  });
}
// Python refuses a float beyond 2^53 as PHP does, so that refusal is a limit.
test('a Python refusal of a float literal beyond 2^53 is a limit', () => {
  assert.match(perLanguageRow({ php: h('9007199254740996'), ts: R, py: R }, '9007199254740995.0')(), /^Hostile: /);
});
