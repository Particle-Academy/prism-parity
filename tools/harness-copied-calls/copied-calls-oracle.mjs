import assert from 'node:assert/strict';

const LABEL = 'COPIED-CALLS';

// The ids of every object call in a stored row's tool_calls.
const callIds = calls => (Array.isArray(calls) ? calls : []).filter(call => call !== null && typeof call === 'object' && !Array.isArray(call)).map(call => call.id);

export function judgeLanguage(spec, language, report) {
  for (const entry of spec.cases) {
    const where = `${language}/${entry.id}`;
    const seen = report.cases?.[entry.id];
    assert.ok(seen && typeof seen === 'object', `${where}: no report`);
    assert.ok(Array.isArray(seen.ran), `${where}: the calls the resume ran must be reported`);
    // Checked on the output itself: a call that only a host's copy carries
    // never runs on its own, and nothing runs twice.
    assert.equal(new Set(seen.ran).size, seen.ran.length, `${where}: a call ran more than once: ${seen.ran.join(', ')}`);
    const asked = new Set(callIds(entry.stored.filter(row => row.harness === true).flatMap(row => row.payload.tool_calls ?? [])));
    for (const id of seen.ran) assert.ok(asked.has(id), `${where}: ${id} ran but no runtime row asked for it`);
    if (seen.step === 'replaced') assert.deepEqual(seen.ran, [], `${where}: a replaced step must run nothing; ran ${seen.ran.join(', ')}`);
    if (seen.decision !== 'accepted') assert.deepEqual(seen.ran, [], `${where}: a refused decision must run nothing; ran ${seen.ran.join(', ')}`);
    assert.equal(seen.decision, entry.expected.decision, `${where}: approving ${entry.decision.approval_id} must be ${entry.expected.decision}; got ${seen.decision}`);
    assert.equal(seen.host_row_tool_calls, entry.expected.host_row_tool_calls, `${where}: the host row must read as ${entry.expected.host_row_tool_calls}; got ${seen.host_row_tool_calls}`);
    assert.equal(seen.step, entry.expected.step, `${where}: the parked step must read ${entry.expected.step}; got ${seen.step}`);
    assert.deepEqual(seen.ran, entry.expected.ran, `${where}: the resume must run exactly ${JSON.stringify(entry.expected.ran)}; ran ${JSON.stringify(seen.ran)}`);
  }
}

// Every language is judged; one failing never hides another's verdict.
export function judgeCopiedCalls(spec, reports) {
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

export function validateCopiedCalls(spec, reports) {
  const verdicts = judgeCopiedCalls(spec, reports);
  const failed = Object.values(verdicts).filter(error => error !== null);
  if (failed.length > 0) throw new Error(`${LABEL} oracle: ${failed.length} of ${spec.languages.length} languages failed\n${verdictLines(verdicts).join('\n')}`);
  return { languages: spec.languages.length, cases: spec.cases.length * spec.languages.length };
}
