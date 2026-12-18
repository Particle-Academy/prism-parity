import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { judgeProviderTools, validateProviderTools, vectorName, verdictLines } from './provider-tools-oracle.mjs';

const spec = JSON.parse(fs.readFileSync(new URL('./provider-tools-cases.json', import.meta.url), 'utf8'));

function goodReport() {
  const row = expected => expected.refused
    ? { refused: true, code: spec.refusal_code, message: expected.message, requests: 0, thread_rows: 0, run_rows: 0, native: { class: 'ProviderToolUndeclared' } }
    : { refused: false, provider_tools: structuredClone(expected.provider_tools), requests: 1 };
  return {
    rows: Object.fromEntries(Object.entries(spec.rows).map(([id, entry]) => [id, row(entry.expected)])),
    near_miss: Object.fromEntries(spec.near_miss.map(entry => [entry.id, row(entry.expected)])),
    echoed_name: Object.fromEntries(spec.echoed_name.vectors.map(vector => [vector.id, { code: spec.refusal_code, message: vector.expected_message }])),
  };
}
const reports = () => Object.fromEntries(spec.languages.map(language => [language, goodReport()]));

function failsWith(mutate, message, language = 'py') {
  const all = reports();
  mutate(all[language]);
  const verdicts = judgeProviderTools(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
  for (const other of spec.languages.filter(entry => entry !== language)) assert.equal(verdicts[other], null, `${other} is judged on its own report`);
}

test('the contract: the declared mode, the narrowing rows and the exact refusal texts', () => {
  assert.deepEqual(spec.mode.provider_tools, [
    { type: 'web_fetch_20250910', name: 'web_fetch', options: { max_uses: 3 } },
    { type: 'web_search_20250305', name: 'web_search', options: { max_uses: 2 } },
  ]);
  assert.deepEqual(spec.rows.narrow.override, ['web_search', 'web_fetch', 'web_search']);
  assert.deepEqual(spec.rows.narrow.expected.provider_tools.map(tool => tool.name), ['web_fetch', 'web_search']);
  assert.deepEqual(spec.rows.off_by_default.expected.provider_tools, []);
  assert.deepEqual(spec.rows.narrow_empty.expected.provider_tools, []);
  assert.equal(spec.rows.undeclared.expected.message, "The provider tool [code_execution] is not declared by this mode. A run may narrow its mode's provider tools, never add one.");
  assert.equal(spec.rows.malformed_override.expected.message, 'A run names the provider tools it keeps as a list of declared tool names.');
  assert.deepEqual(spec.near_miss.map(entry => entry.override[0]), ['web_fetch ', 'Web_Fetch', 'web_fetсh', 'web_fetch_20250910']);
  const echoed = Object.fromEntries(spec.echoed_name.vectors.map(vector => [vector.id, vector]));
  assert.match(echoed.newline.expected_message, /\[web\\u000afetch\]/);
  assert.match(echoed['bidi-override'].expected_message, /\[web\\u202efetch\]/);
  assert.match(echoed['carriage-return-and-nul'].expected_message, /\[a\\u000d\\u0000b\]/);
  assert.match(echoed['line-separator-and-bom'].expected_message, /\[\\u2028x\\ufeff\]/);
  assert.equal(vectorName(echoed['ten-kilobytes']).length, 10240);
  assert.ok(echoed['ten-kilobytes'].expected_message.includes(`[${'a'.repeat(128)}]`));
  assert.ok(echoed['astral-130'].expected_message.includes(`[${'\u{1F527}'.repeat(128)}]`), 'an astral character counts once toward the cap');
});

test('a complete report passes in every language', () => {
  assert.deepEqual(verdictLines(judgeProviderTools(spec, reports())), ['php: PROVIDER-TOOLS PASS', 'ts: PROVIDER-TOOLS PASS', 'py: PROVIDER-TOOLS PASS']);
  assert.deepEqual(validateProviderTools(spec, reports()), { languages: 3, rows: 18, nearMisses: 12, echoedNames: 18 });
});

test('the request carries exactly the declared tools, in order, byte for byte', () => {
  failsWith(report => { report.rows.declared_passes.provider_tools.reverse(); }, /py\/declared_passes: the request must carry exactly these provider tools/);
  failsWith(report => { report.rows.declared_passes.provider_tools[0].options.max_uses = 4; }, /py\/declared_passes: the request must carry exactly/);
  failsWith(report => { report.rows.off_by_default.provider_tools = [spec.mode.provider_tools[0]]; }, /py\/off_by_default: the request must carry exactly/);
  failsWith(report => { report.rows.narrow.provider_tools.push(structuredClone(spec.mode.provider_tools[1])); }, /py\/narrow: the request must carry exactly/);
  failsWith(report => { report.rows.narrow_empty.provider_tools = structuredClone(spec.mode.provider_tools); }, /py\/narrow_empty: the request must carry exactly/);
});

test('an undeclared, near-miss or malformed override is refused before anything is sent or written', () => {
  failsWith(report => { report.rows.undeclared = { refused: false, provider_tools: [], requests: 1 }; }, /py\/undeclared: must be refused/);
  failsWith(report => { report.rows.undeclared.requests = 1; }, /py\/undeclared: a refused run writes and sends nothing; requests was 1/);
  failsWith(report => { report.rows.undeclared.thread_rows = 1; }, /py\/undeclared: a refused run writes and sends nothing; thread_rows was 1/);
  failsWith(report => { report.rows.undeclared.run_rows = 1; }, /py\/undeclared: a refused run writes and sends nothing; run_rows was 1/);
  failsWith(report => { report.rows.undeclared.code = 'invalid_argument'; }, /py\/undeclared: the refusal must be provider_tool_undeclared/);
  failsWith(report => { report.rows.malformed_override.message = 'nope'; }, /py\/malformed_override: the refusal message must be exact/);
  for (const entry of spec.near_miss) {
    failsWith(report => { report.near_miss[entry.id] = { refused: false, provider_tools: [], requests: 1 }; }, new RegExp(`py/near_miss/${entry.id}: must be refused`));
  }
});

test('the echoed name is capped and escaped exactly', () => {
  failsWith(report => { report.echoed_name.newline.message = report.echoed_name.newline.message.replaceAll('\\u000a', '\n'); }, /py\/echoed_name\/newline: the echoed name must be capped and escaped exactly/);
  failsWith(report => { report.echoed_name['ten-kilobytes'].message = report.echoed_name['ten-kilobytes'].message.replaceAll('[', '[a'); }, /py\/echoed_name\/ten-kilobytes/);
  failsWith(report => { delete report.echoed_name['bidi-override']; }, /py\/echoed_name\/bidi-override: no report/);
});

test('every language gets a verdict, and a missing report fails only that language', () => {
  const all = reports();
  delete all.ts;
  assert.deepEqual(verdictLines(judgeProviderTools(spec, all)), ['php: PROVIDER-TOOLS PASS', 'ts: PROVIDER-TOOLS FAIL ts: no report', 'py: PROVIDER-TOOLS PASS']);
});
