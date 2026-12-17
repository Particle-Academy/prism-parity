import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { at, judgeEmptyObjects, validateEmptyObjects, verdictLines } from './empty-objects-oracle.mjs';

const spec = JSON.parse(fs.readFileSync(new URL('./empty-objects-cases.json', import.meta.url), 'utf8'));
const reports = () => Object.fromEntries(spec.languages.map(language => [language, { cases: Object.fromEntries(spec.cases.map(entry => [entry.id, entry.expected])) }]));

function failsWith(mutate, message, language = 'php') {
  const all = reports();
  mutate(all[language].cases);
  const verdicts = judgeEmptyObjects(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
  for (const other of spec.languages.filter(entry => entry !== language)) assert.equal(verdicts[other], null, `${other} is judged on its own report`);
}

test('the contract: each expected read-back holds an empty object at every named path, and the stored row did too', () => {
  for (const entry of spec.cases) {
    const expected = JSON.parse(entry.expected);
    for (const path of entry.empty_objects) {
      assert.deepEqual(at(expected, path), {}, `${entry.id} ${path}`);
      assert.ok(!Array.isArray(at(expected, path)), `${entry.id} ${path} is an object`);
    }
    for (const path of entry.empty_lists ?? []) assert.deepEqual(at(expected, path), [], `${entry.id} ${path}`);
  }
  assert.equal(JSON.stringify(at(spec.cases[0].stored.additional_content, spec.cases[0].empty_objects[0])), '{}');
  assert.ok(spec.cases.some(entry => (entry.empty_lists ?? []).length > 0), 'a control keeps an empty list a list');
});

test('a reference read-back passes in every language', () => {
  assert.deepEqual(verdictLines(judgeEmptyObjects(spec, reports())), spec.languages.map(language => `${language}: EMPTY-OBJECTS PASS`));
  assert.deepEqual(validateEmptyObjects(spec, reports()), { languages: 3, cases: 12 });
});

test('an empty object read back as a list fails, in every place it is kept', () => {
  failsWith(cases => { cases['provider-call-input-empty'] = cases['provider-call-input-empty'].replace('"input":{}', '"input":[]'); }, /php\/provider-call-input-empty: \$\.provider_tool_calls\[0\]\.input must read back as an empty object \{\}; got \[\]/);
  failsWith(cases => { cases['stripped-meta-left-empty'] = cases['stripped-meta-left-empty'].replace('"meta":{}', '"meta":[]'); }, /stripped-meta-left-empty: \$\.provider_tool_calls\[0\]\.content\[0\]\.meta must read back as an empty object/);
  failsWith(cases => { cases['content-block-input-empty'] = cases['content-block-input-empty'].replace('"input":{}', '"input":[]'); }, /content-block-input-empty: \$\.content_blocks\[0\]\.input must read back as an empty object/);
  failsWith(cases => { cases['stripped-meta-left-empty'] = cases['stripped-meta-left-empty'].replace(',"meta":{}', ''); }, /meta must read back as an empty object \{\}; got undefined/);
});

test('an empty list turned into an object fails, and any other difference fails', () => {
  failsWith(cases => { cases['empty-list-stays-a-list'] = cases['empty-list-stays-a-list'].replace('"domains":[]', '"domains":{}'); }, /empty-list-stays-a-list: \$\.provider_tool_calls\[0\]\.input\.domains must read back as an empty list/);
  failsWith(cases => { cases['stripped-meta-left-empty'] = cases['stripped-meta-left-empty'].replace('"meta":{}', '"meta":{"cache_control":{"type":"ephemeral"}}'); }, /stripped-meta-left-empty: \$\.provider_tool_calls\[0\]\.content\[0\]\.meta must read back as an empty object/);
  failsWith(cases => { cases['content-block-input-empty'] = cases['content-block-input-empty'].replace('"text":"done"', '"text":"Done"'); }, /content-block-input-empty: the read-back must be exactly the row as stored/);
});

test('every language gets a verdict, and a missing report fails only that language', () => {
  const all = reports();
  delete all.ts;
  assert.deepEqual(verdictLines(judgeEmptyObjects(spec, all)), ['php: EMPTY-OBJECTS PASS', 'ts: EMPTY-OBJECTS FAIL ts: no report', 'py: EMPTY-OBJECTS PASS']);
});
