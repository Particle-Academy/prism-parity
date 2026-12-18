import assert from 'node:assert/strict';

const LABEL = 'EMPTY-OBJECTS';

// The value at a path like $.a[0].b, or undefined.
export function at(value, path) {
  const steps = [...path.slice(1).matchAll(/\.([A-Za-z_][A-Za-z0-9_]*)|\[(\d+)\]/g)].map(match => match[1] ?? Number(match[2]));
  return steps.reduce((current, step) => (current === null || current === undefined ? undefined : current[step]), value);
}

const isEmptyObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0;
const isEmptyList = value => Array.isArray(value) && value.length === 0;

export function judgeLanguage(spec, language, report) {
  for (const entry of spec.cases) {
    const where = `${language}/${entry.id}`;
    const text = report.cases?.[entry.id];
    assert.equal(typeof text, 'string', `${where}: no report`);
    let seen;
    try {
      seen = JSON.parse(text);
    } catch {
      assert.fail(`${where}: the report is not JSON`);
    }
    // Checked on the output itself, whatever the expected text says.
    for (const path of entry.empty_objects) {
      assert.ok(isEmptyObject(at(seen, path)), `${where}: ${path} must read back as an empty object {}; got ${JSON.stringify(at(seen, path))}`);
    }
    for (const path of entry.empty_lists ?? []) {
      assert.ok(isEmptyList(at(seen, path)), `${where}: ${path} must read back as an empty list []; got ${JSON.stringify(at(seen, path))}`);
    }
    assert.equal(text, entry.expected, `${where}: the read-back must be exactly the row as stored, less the strip; got ${text}`);
  }
}

// Every language is judged; one failing never hides another's verdict.
export function judgeEmptyObjects(spec, reports) {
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

export function validateEmptyObjects(spec, reports) {
  const verdicts = judgeEmptyObjects(spec, reports);
  const failed = Object.values(verdicts).filter(error => error !== null);
  if (failed.length > 0) throw new Error(`${LABEL} oracle: ${failed.length} of ${spec.languages.length} languages failed\n${verdictLines(verdicts).join('\n')}`);
  return { languages: spec.languages.length, cases: spec.cases.length * spec.languages.length };
}
