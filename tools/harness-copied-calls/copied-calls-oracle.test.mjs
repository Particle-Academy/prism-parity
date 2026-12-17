import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { judgeCopiedCalls, validateCopiedCalls, verdictLines } from './copied-calls-oracle.mjs';

const spec = JSON.parse(fs.readFileSync(new URL('./copied-calls-cases.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(spec.cases.map(entry => [entry.id, entry]));
const reports = () => Object.fromEntries(spec.languages.map(language => [language, { cases: Object.fromEntries(spec.cases.map(entry => [entry.id, structuredClone(entry.expected)])) }]));

function failsWith(mutate, message, language = 'ts') {
  const all = reports();
  mutate(all[language].cases);
  const verdicts = judgeCopiedCalls(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
  for (const other of spec.languages.filter(entry => entry !== language)) assert.equal(verdicts[other], null, `${other} is judged on its own report`);
}

test('the contract: the host row holds the exact copy, raw, beside entries that are not objects', () => {
  const host = byId['mixed-copy'].stored[2];
  const parked = byId['mixed-copy'].stored[1];
  assert.equal(host.harness, false);
  assert.deepEqual(host.payload.tool_calls.filter(call => call === null || typeof call !== 'object'), ['x', null, 1]);
  assert.deepEqual(host.payload.tool_calls[1], parked.payload.tool_calls[0], 'an exact copy of the parked call');
  assert.deepEqual(byId['copy-alone'].stored[2].payload.tool_calls, parked.payload.tool_calls);
  assert.deepEqual(byId['mixed-copy'].expected, { host_row_tool_calls: '["x",null,1]', step: 'replaced', decision: 'approval_not_pending', ran: [] });
  assert.deepEqual(byId['copy-alone'].expected, { host_row_tool_calls: null, step: 'paused', decision: 'accepted', ran: ['c1'] });
});

test('a reference report passes in every language', () => {
  assert.deepEqual(verdictLines(judgeCopiedCalls(spec, reports())), spec.languages.map(language => `${language}: COPIED-CALLS PASS`));
  assert.deepEqual(validateCopiedCalls(spec, reports()), { languages: 3, cases: 15 });
});

test('a copied call that runs fails, whatever the step reads', () => {
  failsWith(cases => { cases['mixed-copy'].ran = ['c1']; }, /ts\/mixed-copy: a replaced step must run nothing; ran c1/);
  failsWith(cases => { cases['mixed-copy'].ran = ['c1']; cases['mixed-copy'].step = 'paused'; }, /ts\/mixed-copy: a refused decision must run nothing; ran c1/);
  failsWith(cases => { cases['copy-alone'].ran = ['c1', 'c1']; }, /ts\/copy-alone: a call ran more than once/);
  failsWith(cases => { cases['copy-alone'].ran = ['x']; }, /ts\/copy-alone: x ran but no runtime row asked for it/);
});

test('the host row must read as its own entries, with the copy gone', () => {
  failsWith(cases => { cases['mixed-copy'].host_row_tool_calls = '["x",{"id":"c1","name":"weather","arguments":{"city":"Paris"},"result_id":null,"reasoning_id":null,"reasoning_summary":null},null,1]'; }, /ts\/mixed-copy: the host row must read as \["x",null,1\]/);
  failsWith(cases => { cases['mixed-copy'].host_row_tool_calls = null; }, /ts\/mixed-copy: the host row must read as/);
  failsWith(cases => { cases['copy-alone'].host_row_tool_calls = '[]'; }, /ts\/copy-alone: the host row must read as null/);
});

test('a host row that re-carries the parked row\'s approval or provider item id is a copy of the whole row; its own text alone is not', () => {
  for (const id of ['text-copy-recarries-approval', 'text-copy-recarries-item']) {
    assert.equal(byId[id].stored[2].payload.content, 'Checking.', id);
    assert.deepEqual(byId[id].expected, { host_row_tool_calls: null, step: 'paused', decision: 'accepted', ran: ['c1'] }, id);
  }
  const approval = byId['text-copy-recarries-approval'].stored;
  assert.deepEqual(approval[2].payload.tool_approval_requests, approval[1].payload.tool_approval_requests);
  const item = byId['text-copy-recarries-item'].stored;
  assert.deepEqual(item[2].payload.additional_content.content_blocks, item[1].payload.additional_content.content_blocks);
  assert.deepEqual(byId['text-copy-own-text'].expected, { host_row_tool_calls: '[]', step: 'replaced', decision: 'approval_not_pending', ran: [] });
  failsWith(cases => { cases['text-copy-recarries-approval'].host_row_tool_calls = '[]'; }, /ts\/text-copy-recarries-approval: the host row must read as null/);
  failsWith(cases => { cases['text-copy-recarries-item'].decision = 'approval_not_pending'; cases['text-copy-recarries-item'].ran = []; }, /ts\/text-copy-recarries-item: approving apr_1 must be accepted; got approval_not_pending/);
  failsWith(cases => { cases['text-copy-own-text'].decision = 'accepted'; cases['text-copy-own-text'].ran = ['c1']; }, /ts\/text-copy-own-text: a replaced step must run nothing; ran c1/);
  failsWith(cases => { cases['text-copy-own-text'].decision = 'accepted'; }, /ts\/text-copy-own-text: approving apr_1 must be approval_not_pending; got accepted/);
});

test('the control fails when the approved call does not run', () => {
  failsWith(cases => { cases['copy-alone'].ran = []; }, /ts\/copy-alone: the resume must run exactly \["c1"\]/);
  failsWith(cases => { delete cases['copy-alone'].ran; }, /ts\/copy-alone: the calls the resume ran must be reported/);
});

test('every language gets a verdict, and a missing report fails only that language', () => {
  const all = reports();
  delete all.py;
  assert.deepEqual(verdictLines(judgeCopiedCalls(spec, all)), ['php: COPIED-CALLS PASS', 'ts: COPIED-CALLS PASS', 'py: COPIED-CALLS FAIL py: no report']);
});
