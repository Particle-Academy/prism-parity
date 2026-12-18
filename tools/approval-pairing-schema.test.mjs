import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '@particle-academy/fancy-schema';
import { approvalPairingFailures } from './approval-pairing/contract.mjs';

const check = compile(JSON.parse(readFileSync(new URL('../schema/cases.schema.json', import.meta.url), 'utf8')));
const fixture = () => JSON.parse(readFileSync(new URL('../suites/harness-approval-pairing/cases.json', import.meta.url), 'utf8'));
const first = (document) => document.cases[0];
const laterRow = (document) => document.cases.find((row) => row.later);
const windowRow = (document) => document.cases.find((row) => row.supersede === 'approved_in_window');
const unsuppliedRow = (document) => document.cases.find((row) => row.supersede === 'unsupplied_at_park_resume');

test('harness-approval-pairing contract rejects a row with no rounds unless its supersede records the decisions', () => {
  const document = fixture();
  first(document).rounds = [];
  assert.equal(check(document).valid, true);
  assert.ok(approvalPairingFailures(document).some((failure) => failure.includes('at least one round')));
});

test('the harness-approval-pairing corpus fits the schema and its contract', () => {
  const document = fixture();
  assert.equal(check(document).valid, true);
  assert.deepEqual(approvalPairingFailures(document), []);
});

for (const [name, mutate] of [
  ['an unknown tool', (document) => { first(document).calls[0].name = 'shell'; }],
  ['a call without an id', (document) => { delete first(document).calls[0].id; }],
  ['a non-integer ran entry', (document) => { first(document).expected.ran = ['2']; }],
  ['an authored result column (no recorded run backs it)', (document) => { first(document).result = { php: first(document).expected, ts: first(document).expected, py: first(document).expected }; }],
  ['an agrees column', (document) => { first(document).agrees = true; }],
  ['extra data in an outcome', (document) => { first(document).expected.asked = []; }],
  ['a decision that is not a pair', (document) => { first(document).rounds[0][0] = [0]; }],
  ['an empty round', (document) => { first(document).rounds.push([]); }],
  ['a later step without calls', (document) => { laterRow(document).later.calls = []; }],
  ['extra data in a later result', (document) => { laterRow(document).later.result.run_id = 'run_x'; }],
  ['a negative resume count', (document) => { laterRow(document).later.resumes = -1; }],
  ['an unknown supersede kind', (document) => { windowRow(document).supersede = 'approved_later'; }],
  ['extra data in a turn', (document) => { windowRow(document).expected.turn.run_id = 'run_x'; }],
  ['a turn without stopped_because', (document) => { delete windowRow(document).expected.turn.stopped_because; }],
  ['a negative pending count', (document) => { windowRow(document).expected.turn.pending = -1; }],
  ['an empty decision_refusals list (0.10.0: present only when non-empty)', (document) => { unsuppliedRow(document).expected.decision_refusals = []; }],
  ['an empty resume_refusals list', (document) => { unsuppliedRow(document).expected.resume_refusals = []; }],
  ['a null decision refusal code', (document) => { unsuppliedRow(document).expected.decision_refusals = [null]; }],
]) test(`harness-approval-pairing schema rejects ${name}`, () => {
  const document = fixture(); mutate(document); assert.equal(check(document).valid, false);
});

for (const [name, mutate, pattern] of [
  ['a reversed decision pair', (document) => { first(document).rounds[0][0] = [false, 0]; }, /not an \[index, approved\] pair/],
  ['an index past the issued approvals', (document) => { first(document).rounds[0][1] = [2, true]; }, /first step issued 2/],
  ['one approval decided twice in a round', (document) => { first(document).rounds[0][1] = [0, true]; }, /twice/],
  ['an unsorted ran list', (document) => { first(document).expected.ran = [2, 1]; }, /expected\.ran is not sorted/],
  ['an authored result column', (document) => { first(document).result = { php: first(document).expected }; }, /the result column is refused: no recorded run backs it/],
  ['an agrees column', (document) => { first(document).agrees = true; }, /the agrees column is refused/],
  ['a later round past the later approvals', (document) => { laterRow(document).later.rounds = [[[1, true]]]; }, /later step issued 1/],
  ['a later result approving an approval never issued', (document) => { laterRow(document).later.result.approved = [3]; }, /later\.result approves 3/],
  ['an in-window row with no turn', (document) => { delete windowRow(document).expected.turn; }, /an in-window row records turn \(expected\)/],
  ['a turn on a row that is not in-window', (document) => { first(document).expected.turn = windowRow(document).expected.turn; }, /only an in-window row records turn \(expected\)/],
  ['an unsupplied-at-park call that runs', (document) => { unsuppliedRow(document).expected.ran = [1]; }, /an unsupplied-at-park row expects nothing to run/],
  ['an unsupplied-at-park call left unanswered with no refused decision', (document) => { delete unsuppliedRow(document).expected.decision_refusals; }, /leaves a call unanswered only when its decisions were refused with offer_probe_required/],
  ['an unsupplied-at-park call left unanswered under another refusal', (document) => { unsuppliedRow(document).expected.decision_refusals = ['approval_not_pending']; }, /leaves a call unanswered only when its decisions were refused with offer_probe_required/],
  ['an unsupplied-at-park call answered with other text', (document) => { unsuppliedRow(document).expected.outcomes = ['ok']; }, /expects each call's stored answer to be "Tool call was not run because its tool is not offered" or none/],
  ['an unsupplied-at-park call sent with other text', (document) => { unsuppliedRow(document).expected.wire_outcomes = ['ok']; }, /expects each call's sent answer to be "Tool call was not run because its tool is not offered" or none/],
  ['a host step whose approval is recorded (the 0.9.0 shape)', (document) => { const row = unsuppliedRow(document); delete row.expected.decision_refusals; delete row.expected.resume_refusals; row.expected.decided = [true]; row.expected.outcomes = ['Tool call was not run because its tool is not offered']; row.expected.wire_outcomes = ['Tool call was not run because its tool is not offered']; }, /a host step can only be denied, so the row expects its approval refused with offer_probe_required/],
  ['a host step whose approval is recorded beside a refusal', (document) => { unsuppliedRow(document).expected.decided = [true]; }, /a host step can only be denied, so the row expects no decision recorded for any call/],
  ['a host step whose resume is not refused', (document) => { delete unsuppliedRow(document).expected.resume_refusals; }, /a resume of a host step with a call still undecided is refused with offer_probe_required/],
  ['a host step replaced by a new message whose approval is recorded', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_new_message'); delete row.expected.decision_refusals; row.expected.decided = [true]; }, /apr-0034: a host step can only be denied, so the row expects its approval refused[\s\S]*apr-0034: a host step can only be denied, so the row expects no decision recorded/],
  ['a refused resume that still stores an answer', (document) => { unsuppliedRow(document).expected.outcomes = ['Tool call was not run because its tool is not offered']; }, /a refused resume writes and sends nothing, so outcomes is all null/],
  ['a refused resume that still sends an answer', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_after_copy_resume').expected.wire_outcomes = ['Tool call was not run because its tool is not offered']; }, /apr-0035: a refused resume writes and sends nothing, so wire_outcomes is all null/],
  ['a host step replaced by a new message left unanswered', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_new_message'); row.expected.outcomes = [null]; row.expected.wire_outcomes = [null]; }, /apr-0034: an unsupplied-at-park row leaves a call unanswered only when its decisions were refused with offer_probe_required and its resume was refused \(outcomes\)[\s\S]*\(wire_outcomes\)/],
  ['a host step whose decisions are refused with another code as well', (document) => { unsuppliedRow(document).expected.decision_refusals = ['approval_not_pending', 'offer_probe_required']; }, /the row records one batch of decisions, refused with offer_probe_required and nothing else/],
  ['a call denied before it runs that runs everywhere', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); row.expected.ran = [1]; }, /a call denied before it runs never runs \(expected\.ran \[1\]\)/],
  ['a host step whose resume is refused with another code as well', (document) => { unsuppliedRow(document).expected.resume_refusals = ['offer_probe_required', 'x']; }, /the row resumes once, refused with offer_probe_required and nothing else/],
  ['a corpus with no new-message host-step row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'unsupplied_at_park_new_message'); }, /the corpus has no unsupplied_at_park_new_message row/],
  ['a call denied in the window that runs', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); row.expected.ran = [1]; row.expected.outcomes = ['echo 1']; }, /apr-0031: a call denied before it runs never runs \(expected\.ran \[1\]\)[\s\S]*apr-0031: each call is answered with the denial/],
  ['a denial before the run recorded as an approval', (document) => { document.cases.find((entry) => entry.supersede === 'denied_before_run').expected.decided = [true]; }, /the denial is the decision the thread records \(expected\.decided \[true\]\)/],
  ['a denial before the run answered with a stored result', (document) => { document.cases.find((entry) => entry.supersede === 'denied_before_run').expected.outcomes = ['ok']; }, /each call is answered with the denial \(expected\.outcomes \["ok"\]\)/],
  ['a call denied in the window where another tool runs', (document) => { document.cases.find((entry) => entry.supersede === 'denied_in_window').expected.free = 1; }, /nothing else runs either \(expected\.free 1\)/],
  ['an unsupplied-at-park row where another tool runs', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume').expected.free = 1; }, /an unsupplied-at-park row expects no other tool to run/],
  ['a corpus with no denial-before-the-run row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'denied_before_run'); }, /the corpus has no denied_before_run row/],
  ['an unsupplied-at-park row issuing a different number of approvals', (document) => { unsuppliedRow(document).expected.approvals = 2; }, /an unsupplied-at-park row issues one approval per call \(approvals 2\)/],
  ['a new-message host-step row with a refused resume', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_new_message').expected.resume_refusals = ['offer_probe_required']; }, /apr-0034: only a row that resumes a host step records resume_refusals/],
  ['a row with no rounds expecting a round refusal', (document) => { unsuppliedRow(document).expected.refusals = ['approval_not_pending']; }, /apr-0033: a row with no rounds has no round refusals/],
  ['an unsupplied-at-park row relabelled out of its pin', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume'); row.supersede = 'altered_copy_after_approval'; }, /the corpus has no unsupplied_at_park_resume row/],
  ['an unsupplied-at-park row emptied of its calls', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume'); row.calls = []; row.rounds = []; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) { outcome.approvals = 0; outcome.outcomes = []; outcome.wire_outcomes = []; } }, /an unsupplied-at-park row has at least one call, or it tests nothing/],
  ['a denied-before-run row emptied of its calls', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); row.calls = []; row.rounds = []; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) { outcome.decided = []; outcome.outcomes = []; } }, /a denied-before-run row has at least one call, or it tests nothing/],
  ['a host-written approval that runs the call', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); row.expected.ran = [1]; row.expected.decided = [true]; row.expected.outcomes = ['ok']; }, /apr-0030: an approval a host writes into the thread never runs the call[\s\S]*reads as a denial, not an approval[\s\S]*answered with the history text/],
  ['a host-written approval answered with a denial instead of the history text', (document) => { document.cases.find((entry) => entry.supersede === 'approved_in_window').expected.outcomes = ['User denied tool execution']; }, /apr-0030: each call is answered with the history text/],
  ['a host-written approval row emptied of its calls', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); row.calls = []; row.expected.approvals = 0; row.expected.decided = []; row.expected.outcomes = []; }, /apr-0030: a host-written approval row has at least one call/],
  ['a corpus with no host-written approval row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'approved_in_window'); }, /the corpus has no approved_in_window row/],
  ['an in-window denial whose turn stopped awaiting approval', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) outcome.turn = { ...outcome.turn, awaiting_approval: false }; }, /apr-0031: an in-window row's turn is/],
  ['a corpus with no approval-in-the-window row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'approved_in_window'); }, /the corpus has no approved_in_window row/],
  ['a plain row recording refusals', (document) => { document.cases.find((entry) => entry.id === 'apr-0003').expected.refusals = ['approval_not_pending']; }, /apr-0003: only a row with a supersede or a later step records refusals/],
  ['a host-written approval row issuing no approval', (document) => { document.cases.find((entry) => entry.supersede === 'approved_in_window').expected.approvals = 0; }, /apr-0030: the step issues one approval per call/],
  ['an in-window row deciding in a round', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); row.rounds = [[[0, true]]]; row.expected.refusals = [null]; }, /apr-0030: an in-window row's decision is the host's own write, never a round/],
  ['a later step added to a host-step row', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume').later = { calls: [{ id: 'l1', name: 'echo', args: { n: 9 } }], result: { id: 'l1', name: 'echo', args: { n: 9 }, result: 'x', approved: [0] }, rounds: [], resumes: 0 }; }, /a pinned host-step, in-window or denial row has no later step/],
  ['a denial row issuing no approval', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.approvals = 0; }, /apr-0031: the step issues one approval per call/],
  ['later outcomes on a row with no later step', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume').expected.later_outcomes = ['forged']; }, /only a row with a later step records later_outcomes \(expected\)/],
  ['a pinned row recording a round refusal', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.refusals = ['x']; }, /apr-0030: a pinned host-step, in-window or denial row records no round refusals/],
  ['a denial row deciding in a round', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); row.rounds = [[[0, true]]]; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.refusals = [null]; }, /apr-0032: a pinned host-step, in-window or denial row decides in no round/],
  ['a corpus with no denial-in-the-window row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'denied_in_window'); }, /the corpus has no denied_in_window row/],
  ['a host step with an approval round', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_new_message'); row.rounds = [[[0, true]]]; row.expected.refusals = [null]; }, /apr-0034: a host step's approval is recorded through the decision path, never in a round/],
  ['a refusal entry for a round the row never ran', (document) => { document.cases.find((entry) => entry.supersede === 'denied_before_run').expected.refusals = [null]; }, /apr-0032: one refusal entry per round \(refusals has 1, the row decides 0\)/],
  ['a pinned host-step row skipped by every language', (document) => { unsuppliedRow(document).skip = { php: 'x', ts: 'x', py: 'x' }; }, /no row of this corpus can be skipped \(a pinned host-step, in-window or denial row\)/],
  ['a shared-id row skipped by one language', (document) => { document.cases.find((entry) => entry.id === 'apr-0004').skip = { ts: 'x' }; }, /apr-0004: no row of this corpus can be skipped/],
  ['a deny-only decision refusal on a row whose calls run', (document) => { document.cases.find((entry) => entry.id === 'apr-0003').expected.decision_refusals = ['offer_probe_required']; }, /apr-0003: only a host-step row records decision_refusals/],
  ['a deny-only resume refusal on a denial row', (document) => { document.cases.find((entry) => entry.supersede === 'denied_before_run').expected.resume_refusals = ['offer_probe_required']; }, /only a host-step row records resume_refusals/],
  ['a host-step row with its refusals removed', (document) => { delete unsuppliedRow(document).expected.refusals; }, /a row with a supersede or a later step records refusals/],
]) test(`harness-approval-pairing contract rejects ${name}`, () => {
  const document = fixture(); mutate(document); assert.match(approvalPairingFailures(document).join('\n'), pattern);
});
