import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { agreesFor, caseFailures, expectationFor } from '../recorded-expectations.mjs';
import { judgeDeclarationDigest, verdictLines } from './declaration-digest-oracle.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8'));
const spec = read('./declaration-digest-cases.json');
const dir = new URL('../../recordings/harness-declaration-digest/', import.meta.url);
const recordings = fs.readdirSync(dir).map(name => ({ name, ...JSON.parse(fs.readFileSync(new URL(name, dir), 'utf8')) }));

// Reports equal to each language's own expectation; a language with none gets
// php's, so that what fails is the missing recording.
const reports = () => Object.fromEntries(spec.languages.map(language => [language, {
  cases: Object.fromEntries(spec.cases.map(entry => [entry.id, expectationFor(entry, language) ?? expectationFor(entry, 'php')])),
}]));

function failsWith(mutate, message) {
  const all = reports();
  mutate(all.php.cases);
  const verdicts = judgeDeclarationDigest(spec, all);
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
      assert.equal(value, recording.rows[entry.id], `${entry.id}/${language}`);
    }
    assert.equal(entry.agrees, agreesFor(spec, entry), entry.id);
  }
});

test('the recorded reference passes; a language without its own recording fails and says so', () => {
  const verdicts = judgeDeclarationDigest(spec, reports());
  assert.equal(verdicts.php, null);
  for (const language of ['ts', 'py']) {
    if (spec.cases.every(entry => entry.expected_by_language[language] !== null)) assert.equal(verdicts[language], null);
    else assert.match(verdicts[language].message, new RegExp(`${language}/one-tool: no recorded expectation for ${language}`));
  }
  assert.equal(verdictLines(verdicts)[0], 'php: DECLARATION-DIGEST PASS');
});

test('order and repeats never change a digest; different names always do', () => {
  failsWith(cases => { cases['repeated-and-unordered'] = cases['one-tool']; }, /php\/repeated-and-unordered: the same distinct names as sorted-distinct/);
  failsWith(cases => { cases['outside-the-basic-plane'] = cases['empty']; }, /php\/outside-the-basic-plane: the same distinct names as outside-the-basic-plane-reversed/);
  failsWith(cases => { cases['dotted-and-cased'] = cases['dotted-lowercase']; }, /php\/dotted-and-cased: different distinct names from dotted-lowercase/);
  failsWith(cases => { cases['empty'] = cases['one-tool']; }, /php\/empty: different distinct names from one-tool/);
});

test('a digest that is not 64 lowercase hex, or not the recorded one, fails', () => {
  failsWith(cases => { cases['one-tool'] = cases['one-tool'].toUpperCase(); }, /php\/one-tool: the digest must be 64 lowercase hex/);
  failsWith(cases => { delete cases['dotted-lowercase']; }, /php\/dotted-lowercase: the digest must be 64 lowercase hex/);
  failsWith(cases => { cases['slash-and-non-ascii'] = 'a'.repeat(64); }, /php\/slash-and-non-ascii: the report must be the recorded one/);
});

test('the cases are refused when a relation or a recording is misstated', () => {
  const refused = (mutate, message) => {
    const changed = structuredClone(spec);
    mutate(Object.fromEntries(changed.cases.map(entry => [entry.id, entry])));
    assert.throws(() => judgeDeclarationDigest(changed, reports()), message);
  };
  refused(cases => { cases['one-tool'].same_as = 'empty'; }, /one-tool: same_as empty misstates the lists/);
  refused(cases => { cases['sorted-distinct'].differs_from = 'repeated-and-unordered'; }, /sorted-distinct: differs_from repeated-and-unordered misstates the lists/);
  refused(cases => { cases['empty'].same_as = 'nothing'; }, /empty: same_as names no case nothing/);
  refused(cases => { cases['one-tool'].agrees = true; }, /one-tool: agrees says true, but the recorded values say false/);
});
