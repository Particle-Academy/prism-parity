import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { judgeUnsendableResults, validateUnsendableResults, verdictLines } from './unsendable-results-oracle.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8'));
const spec = read('./unsendable-results-cases.json');
const byId = Object.fromEntries(spec.cases.map(entry => [entry.id, entry]));
const recordings = fs.readdirSync(new URL('../../recordings/harness-unsendable-results/', import.meta.url)).map(name => read(`../../recordings/harness-unsendable-results/${name}`));
const FIXED = "The tool's result could not be serialised, so it was not recorded.";
const applies = (entry, language) => !entry.skip?.[language];
const expectationFor = (entry, language) => entry.expected ?? entry.expected_by_language?.[language] ?? null;

// A report built from the expectations, for every case a language does not skip.
const reports = () => Object.fromEntries(spec.languages.map(language => [language, {
  cases: Object.fromEntries(spec.cases.filter(entry => applies(entry, language)).map(entry => [entry.id, structuredClone(expectationFor(entry, language) ?? expectationFor(entry, 'php'))])),
}]));

function failsWith(mutate, message, language = 'php') {
  const all = reports();
  mutate(all[language].cases);
  const verdicts = judgeUnsendableResults(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
}

test('every expected value is a recording: the PHP artifact holds it byte for byte', () => {
  const php = recordings.filter(recording => recording.language === 'php');
  assert.equal(php.length, 1, 'one PHP recording');
  assert.match(php[0].sha, /^[0-9a-f]{40}$/);
  assert.match(php[0].dependencies['particle-academy/prism'], /^[0-9a-f]{40}$/);
  for (const entry of spec.cases) {
    if (!applies(entry, 'php')) continue;
    assert.deepEqual(expectationFor(entry, 'php'), php[0].rows[entry.id], `${entry.id}: the expectation is the recorded PHP report`);
  }
  for (const entry of spec.cases.filter(item => item.expected_by_language)) {
    for (const language of spec.languages) {
      const value = entry.expected_by_language[language];
      if (value === null) continue;
      const recording = recordings.find(item => item.language === language);
      assert.ok(recording, `${entry.id}/${language}: a value with no ${language} recording`);
      assert.deepEqual(value, recording.rows[entry.id], `${entry.id}/${language}: the expectation is the recorded report`);
    }
  }
});

test('the contract: a sibling with no JSON form is the fixed text; alpha keeps its own result; void is a documented divergence', () => {
  for (const id of ['sibling-not-utf8-text', 'sibling-resource', 'sibling-self-reference']) {
    assert.deepEqual(byId[id].expected, {
      stored: { a: 'a-ok', b: FIXED },
      sent: [{ a: 'a-ok', b: FIXED }, { a: 'a-ok', b: FIXED }],
      finished: true,
      ran: { alpha: 1, beta: 1 },
    }, id);
  }
  const voidRow = byId['void-result'];
  assert.equal(voidRow.expected, undefined);
  assert.match(voidRow.divergence, /documented divergence/);
  assert.equal(voidRow.expected_by_language.php.stored.a, 'a-ok');
  assert.notEqual(voidRow.expected_by_language.php.stored.b, FIXED);
});

test('a reference report passes in every language', () => {
  const all = reports();
  for (const language of ['ts', 'py']) all[language].cases['void-result'] = { ...structuredClone(byId['void-result'].expected_by_language.php), stored: { a: 'a-ok', b: 'null' }, sent: [{ a: 'a-ok', b: 'null' }, { a: 'a-ok', b: 'null' }] };
  const withVoid = structuredClone(spec);
  withVoid.cases.find(entry => entry.id === 'void-result').expected_by_language = { php: byId['void-result'].expected_by_language.php, ts: all.ts.cases['void-result'], py: all.py.cases['void-result'] };
  assert.deepEqual(verdictLines(judgeUnsendableResults(withVoid, all)), spec.languages.map(language => `${language}: UNSENDABLE-RESULTS PASS`));
  assert.deepEqual(validateUnsendableResults(withVoid, all), { languages: 3, cases: 11 });
});

test('a language with no recorded expectation for a divergence row fails, and says so', () => {
  const verdicts = judgeUnsendableResults(spec, reports());
  assert.equal(verdicts.php, null);
  assert.match(verdicts.ts.message, /ts\/void-result: no recorded expectation for ts/);
  assert.match(verdicts.py.message, /py\/void-result: no recorded expectation for py/);
});

test('the completed call keeps its real result, in the row and on the wire', () => {
  failsWith(cases => { cases['sibling-resource'].stored.a = FIXED; }, /php\/sibling-resource: alpha completed and must keep its result a-ok; stored/);
  failsWith(cases => { cases['sibling-resource'].sent[1].a = FIXED; }, /php\/sibling-resource: alpha completed and must be sent a-ok in every later request; request 2/);
  failsWith(cases => { cases['sibling-resource'].stored.a = null; }, /alpha completed and must keep its result a-ok/);
});

test('each tool runs exactly once, and the run goes on', () => {
  failsWith(cases => { cases['sibling-self-reference'].ran.alpha = 2; }, /php\/sibling-self-reference: each tool runs exactly once; ran \{"alpha":2,"beta":1\}/);
  failsWith(cases => { cases['sibling-self-reference'].ran.beta = 0; }, /each tool runs exactly once/);
  failsWith(cases => { cases['sibling-not-utf8-text'].finished = false; }, /php\/sibling-not-utf8-text: the run must go on past the failed call/);
});

test('what is sent is what is stored, in the resume and the next turn alike', () => {
  failsWith(cases => { cases['sibling-resource'].sent[0].b = 'bad'; }, /php\/sibling-resource: beta is sent as it is stored; request 1/);
  failsWith(cases => { cases['sibling-resource'].sent = cases['sibling-resource'].sent.slice(0, 1); }, /php\/sibling-resource: the resume and the next turn must both be reported/);
});

test('the failed call is the fixed text, not the value or an empty answer', () => {
  failsWith(cases => {
    for (const where of [cases['sibling-not-utf8-text'].stored, ...cases['sibling-not-utf8-text'].sent]) where.b = 'bad ';
  }, /php\/sibling-not-utf8-text: beta must be stored as/);
  failsWith(cases => {
    for (const where of [cases['sibling-resource'].stored, ...cases['sibling-resource'].sent]) where.b = '';
  }, /php\/sibling-resource: beta must be stored as/);
});

test('one failing language never hides another verdict', () => {
  const all = reports();
  all.php.cases['sibling-resource'].ran.beta = 2;
  delete all.ts;
  const verdicts = judgeUnsendableResults(spec, all);
  assert.match(verdicts.php.message, /each tool runs exactly once/);
  assert.match(verdicts.ts.message, /ts: no report/);
  assert.match(verdicts.py.message, /no recorded expectation for py/);
});
