import assert from 'node:assert/strict';
import { canonicalJson, judgeEach, throwOnFailure, verdictLines as lines } from '../parity-verdicts.mjs';

const LABEL = 'PROVIDER-TOOLS';

// The name a vector stands for: written out, or built from a repeat spec.
export function vectorName(vector) {
  return vector.name_spec ? vector.name_spec.repeat.repeat(vector.name_spec.count) : vector.name;
}

function judgeRow(spec, at, seen, expected) {
  assert.ok(seen && typeof seen === 'object', `${at}: no report`);
  assert.equal(seen.refused, expected.refused, `${at}: ${expected.refused ? 'must be refused' : 'must not be refused'}; got ${JSON.stringify(seen.code ?? null)} ${JSON.stringify(seen.message ?? null)}`);
  if (!expected.refused) {
    assert.ok(Array.isArray(seen.provider_tools), `${at}: the request's provider tools must be reported`);
    assert.deepEqual(seen.provider_tools.map(canonicalJson), expected.provider_tools.map(canonicalJson), `${at}: the request must carry exactly these provider tools, byte for byte and in order; got ${JSON.stringify(seen.provider_tools)}`);
    assert.ok(Number.isInteger(seen.requests) && seen.requests >= 1, `${at}: the run must reach its client`);
    return;
  }
  assert.equal(seen.code, spec.refusal_code, `${at}: the refusal must be ${spec.refusal_code}; got ${seen.code}`);
  assert.equal(seen.message, expected.message, `${at}: the refusal message must be exact; got ${JSON.stringify(seen.message)}`);
  for (const count of ['requests', 'thread_rows', 'run_rows']) {
    assert.equal(seen[count], expected[count], `${at}: a refused run writes and sends nothing; ${count} was ${seen[count]}`);
  }
}

export function judgeLanguage(spec, language, report) {
  for (const [id, row] of Object.entries(spec.rows)) judgeRow(spec, `${language}/${id}`, report.rows?.[id], row.expected);
  for (const row of spec.near_miss) judgeRow(spec, `${language}/near_miss/${row.id}`, report.near_miss?.[row.id], row.expected);
  for (const vector of spec.echoed_name.vectors) {
    const at = `${language}/echoed_name/${vector.id}`;
    const seen = report.echoed_name?.[vector.id];
    assert.ok(seen && typeof seen === 'object', `${at}: no report`);
    assert.equal(seen.code, spec.refusal_code, `${at}: the refusal must be ${spec.refusal_code}; got ${seen.code}`);
    assert.equal(seen.message, vector.expected_message, `${at}: the echoed name must be capped and escaped exactly; got ${JSON.stringify(seen.message)}`);
  }
}

export function judgeProviderTools(spec, reports) {
  return judgeEach(spec.languages, (language, report) => judgeLanguage(spec, language, report), reports);
}

export const verdictLines = verdicts => lines(LABEL, verdicts);

export function validateProviderTools(spec, reports) {
  throwOnFailure(LABEL, judgeProviderTools(spec, reports));
  return { languages: spec.languages.length, rows: Object.keys(spec.rows).length * spec.languages.length, nearMisses: spec.near_miss.length * spec.languages.length, echoedNames: spec.echoed_name.vectors.length * spec.languages.length };
}
