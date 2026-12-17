import assert from 'node:assert/strict';
import { canonicalJson, judgeEach, throwOnFailure, verdictLines as lines } from '../parity-verdicts.mjs';

const LABEL = 'REPLAYED-MARKS';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUse = entry => isObject(entry) && typeof entry.type === 'string' && entry.type.endsWith('_use');

// Every path at which a key equal to the mark (any ASCII case) remains, never
// descending into a *_use entry's input.
function marksIn(value, mark, path = '$') {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => found.push(...marksIn(item, mark, `${path}[${index}]`)));
    return found;
  }
  if (!isObject(value)) return found;
  for (const [key, child] of Object.entries(value)) {
    if (key.toLowerCase() === mark) found.push(`${path}.${key}`);
    if (key === 'input' && isUse(value)) continue;
    found.push(...marksIn(child, mark, `${path}.${key}`));
  }
  return found;
}

// Checked on the language's own output against the stored row, whatever the
// expected text says: no mark left, each use's input as stored, each entry
// that is not an object in its place.
function judgeInvariants(at, mark, stored, seen) {
  const left = marksIn(seen, mark);
  assert.deepEqual(left, [], `${at}: a replayed provider item may carry no ${mark}; left at ${left.join(', ')}`);
  for (const list of ['provider_tool_calls', 'provider_tool_results']) {
    const before = stored[list];
    if (!Array.isArray(before)) continue;
    const after = seen[list];
    assert.ok(Array.isArray(after) && after.length === before.length, `${at}: ${list} must keep every entry`);
    before.forEach((entry, index) => {
      if (!isObject(entry)) {
        assert.equal(canonicalJson(after[index]), canonicalJson(entry), `${at}: ${list}[${index}] is not an object and must be kept as stored`);
      } else if (isUse(entry) && 'input' in entry) {
        assert.equal(canonicalJson(after[index]?.input), canonicalJson(entry.input), `${at}: ${list}[${index}].input must be replayed exactly as the call ran`);
      }
    });
  }
}

export function judgeLanguage(spec, language, report) {
  for (const entry of spec.cases) {
    const at = `${language}/${entry.id}`;
    const text = report.cases?.[entry.id];
    assert.equal(typeof text, 'string', `${at}: no report`);
    let seen;
    try {
      seen = JSON.parse(text);
    } catch {
      assert.fail(`${at}: the report is not JSON`);
    }
    judgeInvariants(at, spec.mark, entry.stored.additional_content, seen);
    assert.equal(text, entry.expected, `${at}: the read-back must match the reference byte for byte; got ${text}`);
  }
}

export function judgeReplayedMarks(spec, reports) {
  return judgeEach(spec.languages, (language, report) => judgeLanguage(spec, language, report), reports);
}

export const verdictLines = verdicts => lines(LABEL, verdicts);

export function validateReplayedMarks(spec, reports) {
  throwOnFailure(LABEL, judgeReplayedMarks(spec, reports));
  return { languages: spec.languages.length, cases: spec.cases.length * spec.languages.length };
}

export { marksIn };
