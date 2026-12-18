import assert from 'node:assert/strict';
import { applies, caseFailures, expectationFor } from '../recorded-expectations.mjs';

const LABEL = 'DECLARATION-DIGEST';
const HEX = /^[0-9a-f]{64}$/;

// The relations the cases name are checked on each language's OWN output
// before its recording: two lists with the same distinct names have one
// digest (order and repeats never change it), and two lists whose distinct
// names differ never share one. Then the report must equal that language's
// own recording.
export function judgeLanguage(spec, language, report) {
  const seen = id => report.cases?.[id];
  for (const entry of spec.cases) {
    if (!applies(entry, language)) continue;
    const where = `${language}/${entry.id}`;
    const expected = expectationFor(entry, language);
    assert.ok(expected !== null, `${where}: no recorded expectation for ${language}`);
    assert.ok(typeof seen(entry.id) === 'string' && HEX.test(seen(entry.id)), `${where}: the digest must be 64 lowercase hex characters; reported ${JSON.stringify(seen(entry.id))}`);
    if (entry.same_as !== undefined) assert.equal(seen(entry.id), seen(entry.same_as), `${where}: the same distinct names as ${entry.same_as}, so the same digest`);
    if (entry.differs_from !== undefined) assert.notEqual(seen(entry.id), seen(entry.differs_from), `${where}: different distinct names from ${entry.differs_from}, so a different digest`);
    assert.equal(seen(entry.id), expected, `${where}: the report must be the recorded one`);
  }
}

// The relations themselves are refused when they misstate the lists.
function relationFailures(spec) {
  const byId = Object.fromEntries(spec.cases.map(entry => [entry.id, entry]));
  const names = entry => JSON.stringify([...new Set(entry.tools)].sort());
  const failures = [];
  for (const entry of spec.cases) {
    if (!Array.isArray(entry.tools) || !entry.tools.every(tool => typeof tool === 'string')) failures.push(`${entry.id}: tools must be a list of names`);
    for (const [key, same] of [['same_as', true], ['differs_from', false]]) {
      if (entry[key] === undefined) continue;
      const other = byId[entry[key]];
      if (!other) failures.push(`${entry.id}: ${key} names no case ${entry[key]}`);
      else if ((names(entry) === names(other)) !== same) failures.push(`${entry.id}: ${key} ${entry[key]} misstates the lists`);
    }
  }
  return failures;
}

// Every language is judged; one failing never hides another's verdict.
export function judgeDeclarationDigest(spec, reports) {
  const shape = [...caseFailures(spec), ...relationFailures(spec)];
  if (shape.length > 0) throw new Error(`${LABEL} cases refused: ${shape.join('; ')}`);
  const verdicts = {};
  for (const language of spec.languages) {
    try {
      if (!reports[language] || typeof reports[language] !== 'object') throw new Error(`${language}: no report`);
      judgeLanguage(spec, language, reports[language]);
      verdicts[language] = null;
    } catch (error) {
      verdicts[language] = error;
    }
  }
  return verdicts;
}

export const verdictLines = verdicts => Object.entries(verdicts).map(([language, error]) => error === null ? `${language}: ${LABEL} PASS` : `${language}: ${LABEL} FAIL ${String(error.message).split('\n')[0]}`);
