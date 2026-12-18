import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { agreesFor, caseFailures, expectationFor, judgeUnsendableResults, validateUnsendableResults, verdictLines } from './unsendable-results-oracle.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8'));
const spec = read('./unsendable-results-cases.json');
const byId = Object.fromEntries(spec.cases.map(entry => [entry.id, entry]));
const recordings = fs.readdirSync(new URL('../../recordings/harness-unsendable-results/', import.meta.url)).map(name => read(`../../recordings/harness-unsendable-results/${name}`));
const FIXED = "The tool's result could not be serialised, so it was not recorded.";
const applies = (entry, language) => !entry.skip?.[language];
const SIBLINGS = ['sibling-not-utf8-text', 'sibling-resource', 'sibling-self-reference'];
const fixedForm = { stored: { a: 'a-ok', b: FIXED }, sent: [{ a: 'a-ok', b: FIXED }, { a: 'a-ok', b: FIXED }], finished: true, ran: { alpha: 1, beta: 1 } };
const nullForm = { stored: { a: 'a-ok', b: 'null' }, sent: [{ a: 'a-ok', b: 'null' }, { a: 'a-ok', b: 'null' }], finished: true, ran: { alpha: 1, beta: 1 } };

// A spec in which every applicable language has a value. A test fixture only,
// standing in for recordings that do not exist yet; the committed cases are
// never built this way.
function fullyRecorded() {
  const full = structuredClone(spec);
  for (const entry of full.cases) {
    for (const language of full.languages) {
      if (!applies(entry, language) || entry.expected_by_language[language] !== null) continue;
      entry.expected_by_language[language] = structuredClone(entry.id === 'void-result' ? nullForm : fixedForm);
    }
    entry.agrees = agreesFor(full, entry);
  }
  return full;
}

// Reports that equal each language's own expectation (php's where a language
// has none yet, so that the missing recording is what fails).
const reportsFor = (source, fallback = true) => Object.fromEntries(source.languages.map(language => [language, {
  cases: Object.fromEntries(source.cases.filter(entry => applies(entry, language)).map(entry => [entry.id, structuredClone(expectationFor(entry, language) ?? (fallback ? expectationFor(entry, 'php') : null))])),
}]));
const reports = () => reportsFor(spec);

function failsWith(mutate, message, language = 'php') {
  const all = reports();
  mutate(all[language].cases);
  const verdicts = judgeUnsendableResults(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
}

test('every expected value is a recording: each language\'s value is its own artifact, byte for byte', () => {
  const php = recordings.filter(recording => recording.language === 'php');
  assert.equal(php.length, 1, 'one PHP recording');
  assert.match(php[0].sha, /^[0-9a-f]{40}$/);
  assert.match(php[0].dependencies['particle-academy/prism'], /^[0-9a-f]{40}$/);
  for (const entry of spec.cases) {
    if (!applies(entry, 'php')) continue;
    assert.deepEqual(expectationFor(entry, 'php'), php[0].rows[entry.id], `${entry.id}: the expectation is the recorded PHP report`);
  }
  for (const entry of spec.cases) {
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
  assert.deepEqual(caseFailures(spec), []);
  for (const id of SIBLINGS) {
    for (const language of spec.languages) {
      const value = byId[id].expected_by_language[language];
      if (value !== null) assert.deepEqual(value, fixedForm, `${id}/${language}`);
    }
  }
  const voidRow = byId['void-result'];
  assert.match(voidRow.divergence, /documented divergence/);
  assert.equal(voidRow.agrees, false);
  assert.equal(voidRow.expected_by_language.php.stored.a, 'a-ok');
  assert.notEqual(voidRow.expected_by_language.php.stored.b, FIXED);
});

test('the cases carry no shared column, and agrees is what the recordings say', () => {
  const refused = (mutate, message) => {
    const changed = structuredClone(spec);
    mutate(Object.fromEntries(changed.cases.map(entry => [entry.id, entry])));
    const failures = caseFailures(changed);
    assert.ok(failures.some(failure => message.test(failure)), `expected ${message}; got ${JSON.stringify(failures)}`);
    assert.throws(() => judgeUnsendableResults(changed, reports()), /UNSENDABLE-RESULTS cases refused/);
  };
  refused(cases => { cases['sibling-resource'].expected = structuredClone(fixedForm); }, /sibling-resource: the shared expected column is refused/);
  refused(cases => { cases['sibling-resource'].agrees = true; }, /sibling-resource: agrees says true, but the recorded values say false/);
  refused(cases => { delete cases['sibling-resource'].agrees; }, /sibling-resource: agrees is required/);
  refused(cases => { delete cases['sibling-resource'].expected_by_language.py; }, /sibling-resource: expected_by_language has no py entry/);
  refused(cases => { cases['sibling-not-utf8-text'].expected_by_language.ts = structuredClone(fixedForm); }, /sibling-not-utf8-text: ts skips this case/);
  refused(cases => { delete cases['void-result'].expected_by_language; }, /void-result: expected_by_language is required/);

  const full = fullyRecorded();
  assert.deepEqual(caseFailures(full), []);
  assert.equal(full.cases.find(entry => entry.id === 'sibling-resource').agrees, true);
  assert.equal(full.cases.find(entry => entry.id === 'sibling-not-utf8-text').agrees, true, 'a skipped language does not hold agreement back');
  assert.equal(full.cases.find(entry => entry.id === 'void-result').agrees, false, 'the void forms differ, so they cannot agree');
  full.cases.find(entry => entry.id === 'sibling-resource').agrees = false;
  assert.ok(caseFailures(full).some(failure => /sibling-resource: agrees says false, but the recorded values say true/.test(failure)));
  const sameVoid = fullyRecorded();
  const voidEntry = sameVoid.cases.find(entry => entry.id === 'void-result');
  for (const language of sameVoid.languages) voidEntry.expected_by_language[language] = structuredClone(nullForm);
  voidEntry.agrees = true;
  assert.ok(caseFailures(sameVoid).some(failure => /void-result: a documented divergence cannot agree/.test(failure)));
});

test('a reference report passes in every language', () => {
  const full = fullyRecorded();
  const all = reportsFor(full, false);
  assert.deepEqual(verdictLines(judgeUnsendableResults(full, all)), full.languages.map(language => `${language}: UNSENDABLE-RESULTS PASS`));
  assert.deepEqual(validateUnsendableResults(full, all), { languages: 3, cases: 11 });
});

test('each language is judged against its own recording, never another language\'s', () => {
  const full = fullyRecorded();
  const all = reportsFor(full, false);
  all.ts.cases['void-result'] = structuredClone(full.cases.find(entry => entry.id === 'void-result').expected_by_language.php);
  const verdicts = judgeUnsendableResults(full, all);
  assert.equal(verdicts.php, null);
  assert.equal(verdicts.py, null);
  assert.match(verdicts.ts.message, /ts\/void-result: beta must be stored as "null"/);
});

test('a language with no recording of its own fails every case it applies to, and says so', () => {
  const verdicts = judgeUnsendableResults(spec, reports());
  assert.equal(verdicts.php, null);
  assert.match(verdicts.ts.message, /ts\/sibling-resource: no recorded expectation for ts/);
  assert.match(verdicts.py.message, /py\/sibling-not-utf8-text: no recorded expectation for py/);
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
