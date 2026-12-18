import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { judgeReplayedMarks, marksIn, validateReplayedMarks, verdictLines } from './replayed-marks-oracle.mjs';

const spec = JSON.parse(fs.readFileSync(new URL('./replayed-marks-cases.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(spec.cases.map(entry => [entry.id, entry]));
const reports = () => Object.fromEntries(spec.languages.map(language => [language, { cases: Object.fromEntries(spec.cases.map(entry => [entry.id, entry.expected])) }]));

function failsWith(mutate, message, language = 'ts') {
  const all = reports();
  mutate(all[language].cases);
  const verdicts = judgeReplayedMarks(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
  for (const other of spec.languages.filter(entry => entry !== language)) assert.equal(verdicts[other], null, `${other} is judged on its own report`);
}
const edit = (cases, id, from, to) => {
  assert.ok(cases[id].includes(from), `${id} holds ${from}`);
  cases[id] = cases[id].replace(from, to);
};

test('the contract: every stored case carries a mark, and no expected read-back keeps one outside a use\'s input', () => {
  for (const entry of spec.cases) {
    // lookalikes-kept stores only keys that resemble the mark.
    if (entry.id !== 'lookalikes-kept') assert.ok(JSON.stringify(entry.stored).toLowerCase().includes('"cache_control"'), `${entry.id} stores a mark`);
    assert.deepEqual(marksIn(JSON.parse(entry.expected), spec.mark), [], entry.id);
  }
  assert.ok(byId['use-keeps-its-input'].expected.includes('"input":{"q":"x","cache_control":{"type":"ephemeral"}}'), 'a mark-named key inside a use\'s input is the call\'s, and kept');
  assert.ok(byId['lookalikes-kept'].expected.includes('"cache_controls":1,"cache-control":2,"xcache_control":3'));
  assert.ok(byId['non-objects-pass-through'].expected.startsWith('{"provider_tool_calls":["x",null,1,'));
});

test('a reference read-back passes in every language', () => {
  assert.deepEqual(verdictLines(judgeReplayedMarks(spec, reports())), spec.languages.map(language => `${language}: REPLAYED-MARKS PASS`));
  assert.deepEqual(validateReplayedMarks(spec, reports()), { languages: 3, cases: 18 });
});

test('a mark left on a replayed use or result fails, in any case and at any depth', () => {
  failsWith(cases => edit(cases, 'use-keeps-its-input', '"name":"web_search",', '"name":"web_search","cache_control":{"type":"ephemeral"},'), /ts\/use-keeps-its-input: a replayed provider item may carry no cache_control; left at \$\.provider_tool_calls\[0\]\.cache_control/);
  failsWith(cases => edit(cases, 'result-kept-in-calls', '"url":"u"', '"url":"u","Cache_Control":{"type":"ephemeral"}'), /left at \$\.provider_tool_calls\[0\]\.content\[0\]\.Cache_Control/);
  failsWith(cases => edit(cases, 'depth-three', '"meta":{"k":1}', '"meta":{"k":1,"cAcHe_CoNtRoL":{"type":"ephemeral"}}'), /ts\/depth-three: a replayed provider item may carry no cache_control/);
  failsWith(cases => edit(cases, 'use-and-result-together', '"provider_tool_results":[{"type":"web_fetch_tool_result","tool_use_id":"srv_3","content":{"type":"web_fetch_result","url":"u"}}]', '"provider_tool_results":[{"type":"web_fetch_tool_result","tool_use_id":"srv_3","content":{"type":"web_fetch_result","url":"u","cache_control":{"type":"ephemeral"}}}]'), /left at \$\.provider_tool_results\[0\]\.content\.cache_control/);
});

test('a use\'s input changed by the strip fails, even when the text would otherwise match', () => {
  failsWith(cases => edit(cases, 'use-keeps-its-input', '"input":{"q":"x","cache_control":{"type":"ephemeral"}}', '"input":{"q":"x"}'), /ts\/use-keeps-its-input: provider_tool_calls\[0\]\.input must be replayed exactly as the call ran/);
  failsWith(cases => edit(cases, 'use-and-result-together', '"Cache_Control":"kept"', '"kept":"kept"'), /provider_tool_calls\[0\]\.input must be replayed exactly/);
});

test('an entry that is not an object must stay in place, and a dropped entry fails', () => {
  failsWith(cases => edit(cases, 'non-objects-pass-through', '["x",null,1,', '["x",1,null,'), /ts\/non-objects-pass-through: provider_tool_calls\[1\] is not an object and must be kept as stored/);
  failsWith(cases => edit(cases, 'non-objects-pass-through', '["x",null,1,', '["x",1,'), /provider_tool_calls must keep every entry/);
});

test('any other difference from the reference fails, and a lookalike key removed fails', () => {
  failsWith(cases => edit(cases, 'lookalikes-kept', '"cache-control":2,', ''), /ts\/lookalikes-kept: the read-back must match the reference byte for byte/);
  failsWith(cases => edit(cases, 'depth-three', '"meta":{"k":1}', '"meta":{"k":1} '), /ts\/depth-three: the read-back must match the reference byte for byte/);
});

test('every language gets a verdict, and a missing or broken report fails only that language', () => {
  const all = reports();
  delete all.py;
  all.ts.cases['lookalikes-kept'] = '{';
  assert.deepEqual(verdictLines(judgeReplayedMarks(spec, all)), ['php: REPLAYED-MARKS PASS', 'ts: REPLAYED-MARKS FAIL ts/lookalikes-kept: the report is not JSON', 'py: REPLAYED-MARKS FAIL py: no report']);
});
