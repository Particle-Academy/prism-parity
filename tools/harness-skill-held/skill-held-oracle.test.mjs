import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { agreesFor, caseFailures, expectationFor } from '../recorded-expectations.mjs';
import { judgeSkillHeld, verdictLines } from './skill-held-oracle.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8'));
const spec = read('./skill-held-cases.json');
const dir = new URL('../../recordings/harness-skill-held/', import.meta.url);
const recordings = fs.readdirSync(dir).map(name => ({ name, ...JSON.parse(fs.readFileSync(new URL(name, dir), 'utf8')) }));

// Reports equal to each language's own expectation; a language with none gets
// php's, so that what fails is the missing recording.
const reports = () => Object.fromEntries(spec.languages.map(language => [language, {
  cases: Object.fromEntries(spec.cases.map(entry => [entry.id, structuredClone(expectationFor(entry, language) ?? expectationFor(entry, 'php'))])),
}]));

function failsWith(mutate, message) {
  const all = reports();
  mutate(all.php.cases);
  const verdicts = judgeSkillHeld(spec, all);
  assert.notEqual(verdicts.php, null, 'php should fail');
  assert.match(verdicts.php.message, message);
}

test('every value is its own language\'s recording, byte for byte, named by its commit', () => {
  assert.deepEqual(caseFailures(spec), []);
  for (const recording of recordings) {
    assert.match(recording.sha, /^[0-9a-f]{40}$/);
    assert.equal(recording.name, `${recording.language}-${recording.sha}.json`);
  }
  for (const entry of spec.cases) {
    for (const language of spec.languages) {
      const value = entry.expected_by_language[language];
      if (value === null) continue;
      const recording = recordings.find(item => item.language === language);
      assert.ok(recording, `${entry.id}/${language}: a value with no ${language} recording`);
      assert.deepEqual(value, recording.rows[entry.id], `${entry.id}/${language}`);
    }
    assert.equal(entry.agrees, agreesFor(spec, entry), entry.id);
  }
});

test('the ruling: only the controls run booking, once; every other case never runs it', () => {
  for (const entry of spec.cases) assert.equal(entry.ruled_runs, entry.id.startsWith('control-') ? 1 : 0, entry.id);
  for (const entry of spec.cases) {
    const php = entry.expected_by_language.php;
    assert.equal(php.ran, entry.ruled_runs, entry.id);
  }
});

test('the recorded reference passes; a language without its own recording fails and says so', () => {
  const verdicts = judgeSkillHeld(spec, reports());
  assert.equal(verdicts.php, null);
  assert.match(verdicts.ts.message, /ts\/model-call-before-read: no recorded expectation for ts/);
  assert.match(verdicts.py.message, /py\/model-call-before-read: no recorded expectation for py/);
  assert.equal(verdictLines(verdicts)[0], 'php: SKILL-HELD PASS');
});

test('a held tool that runs fails, whatever was recorded', () => {
  failsWith(cases => { cases['released-by-another-skill'].ran = 1; }, /php\/released-by-another-skill: booking must run 0 time\(s\); it ran 1/);
  failsWith(cases => { cases['host-step-not-held'].ran = 1; }, /php\/host-step-not-held: booking must run 0 time\(s\)/);
  failsWith(cases => { cases['parker-without-skills'].results = ['booking done']; }, /php\/parker-without-skills: the stored results must show booking ran 0 time/);
});

test('a control that does not run, or runs twice, fails', () => {
  failsWith(cases => { cases['control-read-in-parking-run'].ran = 0; }, /php\/control-read-in-parking-run: booking must run 1 time\(s\); it ran 0/);
  failsWith(cases => { cases['control-executor-declares-read-skill'].ran = 2; }, /booking must run 1 time\(s\); it ran 2/);
  failsWith(cases => { cases['control-read-in-parking-run'].results = []; }, /the stored results must show booking ran 1 time/);
});

test('any other difference from the recording fails', () => {
  failsWith(cases => { cases['host-step-held'].decision_refusals = []; }, /php\/host-step-held: the report must be the recorded one/);
  failsWith(cases => { cases['released-by-another-skill'].offered = [false, false, false]; }, /the report must be the recorded one/);
  failsWith(cases => { delete cases['released-by-another-skill'].pending; }, /must be reported/);
});

test('the cases are refused when the ruling or a recording is misstated', () => {
  const refused = (mutate, message) => {
    const changed = structuredClone(spec);
    mutate(Object.fromEntries(changed.cases.map(entry => [entry.id, entry])));
    assert.throws(() => judgeSkillHeld(changed, reports()), message);
  };
  refused(cases => { cases['host-step-held'].ruled_runs = 2; }, /host-step-held: ruled_runs must be 0 or 1/);
  refused(cases => { cases['host-step-held'].agrees = true; }, /host-step-held: agrees says true, but the recorded values say false/);
  refused(cases => { cases['host-step-held'].expected = {}; }, /host-step-held: the shared expected column is refused/);
});
