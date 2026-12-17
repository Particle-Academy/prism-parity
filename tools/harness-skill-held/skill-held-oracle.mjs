import assert from 'node:assert/strict';
import { applies, caseFailures, expectationFor } from '../recorded-expectations.mjs';

const LABEL = 'SKILL-HELD';

// Every case's report is checked on its output against the ruling first:
// booking's handler ran exactly ruled_runs times, a stored result of it says
// it ran only when it did, and a run with nothing left to decide is not left
// waiting. Then the report must equal that language's own recording.
export function judgeLanguage(spec, language, report) {
  for (const entry of spec.cases) {
    if (!applies(entry, language)) continue;
    const where = `${language}/${entry.id}`;
    const expected = expectationFor(entry, language);
    assert.ok(expected !== null, `${where}: no recorded expectation for ${language}`);
    const seen = report.cases?.[entry.id];
    assert.ok(seen && typeof seen === 'object', `${where}: no report`);
    assert.equal(seen.ran, entry.ruled_runs, `${where}: booking must run ${entry.ruled_runs} time(s); it ran ${JSON.stringify(seen.ran)}`);
    assert.ok(Array.isArray(seen.results), `${where}: results must be reported`);
    const done = seen.results.filter(result => result === 'booking done').length;
    assert.equal(done, entry.ruled_runs, `${where}: the stored results must show booking ran ${entry.ruled_runs} time(s); stored ${JSON.stringify(seen.results)}`);
    assert.ok(Array.isArray(seen.offered) && Array.isArray(seen.decision_refusals) && Array.isArray(seen.resume_refusals) && Number.isInteger(seen.pending), `${where}: offered, decision_refusals, resume_refusals and pending must be reported`);
    assert.deepEqual(seen, expected, `${where}: the report must be the recorded one`);
  }
}

// Every language is judged; one failing never hides another's verdict.
export function judgeSkillHeld(spec, reports) {
  const shape = caseFailures(spec);
  for (const entry of spec.cases) if (entry.ruled_runs !== 0 && entry.ruled_runs !== 1) shape.push(`${entry.id}: ruled_runs must be 0 or 1`);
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
