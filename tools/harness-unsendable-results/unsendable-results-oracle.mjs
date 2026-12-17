import assert from 'node:assert/strict';

const LABEL = 'UNSENDABLE-RESULTS';

// The expectation a language is judged against: that language's OWN recorded
// report (null: none yet). There is no shared column: a value copied from
// another language's recording is what row provenance forbids.
export const expectationFor = (entry, language) => entry.expected_by_language?.[language] ?? null;

const applies = (entry, language) => !entry.skip?.[language];

// agrees, recomputed: every language the case applies to has a recorded value,
// and the values are identical.
export function agreesFor(spec, entry) {
  const values = spec.languages.filter(language => applies(entry, language)).map(language => expectationFor(entry, language));
  return values.every(value => value !== null) && values.every(value => JSON.stringify(value) === JSON.stringify(values[0]));
}

// The shape of the cases themselves, refused before any report is judged.
export function caseFailures(spec) {
  const failures = [];
  for (const entry of spec.cases) {
    if ('expected' in entry) failures.push(`${entry.id}: the shared expected column is refused: each language is pinned to its own recording in expected_by_language`);
    const byLanguage = entry.expected_by_language;
    if (!byLanguage || typeof byLanguage !== 'object') {
      failures.push(`${entry.id}: expected_by_language is required`);
      continue;
    }
    for (const language of spec.languages) {
      if (!(language in byLanguage)) failures.push(`${entry.id}: expected_by_language has no ${language} entry (null when not yet recorded)`);
      else if (!applies(entry, language) && byLanguage[language] !== null) failures.push(`${entry.id}: ${language} skips this case, so it has no recorded value`);
    }
    for (const language of Object.keys(byLanguage)) if (!spec.languages.includes(language)) failures.push(`${entry.id}: expected_by_language names an unknown language ${language}`);
    if (typeof entry.agrees !== 'boolean') failures.push(`${entry.id}: agrees is required`);
    else if (entry.agrees !== agreesFor(spec, entry)) failures.push(`${entry.id}: agrees says ${entry.agrees}, but the recorded values say ${agreesFor(spec, entry)}`);
    if (entry.divergence !== undefined && entry.agrees !== false) failures.push(`${entry.id}: a documented divergence cannot agree`);
  }
  return failures;
}

export function judgeLanguage(spec, language, report) {
  for (const entry of spec.cases) {
    if (!applies(entry, language)) continue;
    const where = `${language}/${entry.id}`;
    const expected = expectationFor(entry, language);
    assert.ok(expected !== null, `${where}: no recorded expectation for ${language}`);
    const seen = report.cases?.[entry.id];
    assert.ok(seen && typeof seen === 'object', `${where}: no report`);
    // Checked on the output itself, before the expectation: the call that
    // completed keeps its own result everywhere, nothing runs twice, the run
    // goes on, and what is sent is what is stored.
    assert.deepEqual(seen.ran, { alpha: 1, beta: 1 }, `${where}: each tool runs exactly once; ran ${JSON.stringify(seen.ran)}`);
    assert.equal(seen.finished, true, `${where}: the run must go on past the failed call`);
    assert.equal(seen.stored?.a, 'a-ok', `${where}: alpha completed and must keep its result a-ok; stored ${JSON.stringify(seen.stored?.a)}`);
    assert.ok(Array.isArray(seen.sent) && seen.sent.length >= 2, `${where}: the resume and the next turn must both be reported`);
    seen.sent.forEach((request, at) => {
      assert.equal(request?.a, 'a-ok', `${where}: alpha completed and must be sent a-ok in every later request; request ${at + 1} sent ${JSON.stringify(request?.a)}`);
      assert.equal(request?.b, seen.stored?.b, `${where}: beta is sent as it is stored; request ${at + 1} sent ${JSON.stringify(request?.b)}, stored ${JSON.stringify(seen.stored?.b)}`);
    });
    assert.equal(seen.stored?.b, expected.stored.b, `${where}: beta must be stored as ${JSON.stringify(expected.stored.b)}; stored ${JSON.stringify(seen.stored?.b)}`);
    assert.deepEqual(seen, expected, `${where}: the report must be the recorded one`);
  }
}

// Every language is judged; one failing never hides another's verdict.
export function judgeUnsendableResults(spec, reports) {
  const shape = caseFailures(spec);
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

export function validateUnsendableResults(spec, reports) {
  const verdicts = judgeUnsendableResults(spec, reports);
  const failed = Object.values(verdicts).filter(error => error !== null);
  if (failed.length > 0) throw new Error(`${LABEL} oracle: ${failed.length} of ${spec.languages.length} languages failed\n${verdictLines(verdicts).join('\n')}`);
  const cases = spec.languages.reduce((count, language) => count + spec.cases.filter(entry => applies(entry, language)).length, 0);
  return { languages: spec.languages.length, cases };
}
