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
  ['a missing native result', (document) => { delete first(document).result.py; }],
  ['an unregistered language', (document) => { first(document).result.ruby = first(document).expected; }],
  ['extra data in an outcome', (document) => { first(document).result.php.asked = []; }],
  ['a decision that is not a pair', (document) => { first(document).rounds[0][0] = [0]; }],
  ['an empty round', (document) => { first(document).rounds.push([]); }],
  ['a later step without calls', (document) => { laterRow(document).later.calls = []; }],
  ['extra data in a later result', (document) => { laterRow(document).later.result.run_id = 'run_x'; }],
  ['a negative resume count', (document) => { laterRow(document).later.resumes = -1; }],
  ['an unknown supersede kind', (document) => { windowRow(document).supersede = 'approved_later'; }],
  ['extra data in a turn', (document) => { windowRow(document).expected.turn.run_id = 'run_x'; }],
  ['a turn without stopped_because', (document) => { delete windowRow(document).expected.turn.stopped_because; }],
  ['a negative pending count', (document) => { windowRow(document).expected.turn.pending = -1; }],
]) test(`harness-approval-pairing schema rejects ${name}`, () => {
  const document = fixture(); mutate(document); assert.equal(check(document).valid, false);
});

for (const [name, mutate, pattern] of [
  ['a reversed decision pair', (document) => { first(document).rounds[0][0] = [false, 0]; }, /not an \[index, approved\] pair/],
  ['an index past the issued approvals', (document) => { first(document).rounds[0][1] = [2, true]; }, /first step issued 2/],
  ['one approval decided twice in a round', (document) => { first(document).rounds[0][1] = [0, true]; }, /twice/],
  ['an unsorted ran list', (document) => { first(document).result.ts.ran = [2, 1]; }, /ts\.ran is not sorted/],
  ['agreement that hides a changed outcome', (document) => { first(document).result.ts = { approvals: 2, free: 0, ran: [1, 2] }; }, /agreement does not match/],
  ['a later round past the later approvals', (document) => { laterRow(document).later.rounds = [[[1, true]]]; }, /later step issued 1/],
  ['a later result approving an approval never issued', (document) => { laterRow(document).later.result.approved = [3]; }, /later\.result approves 3/],
  ['an in-window row with no turn', (document) => { delete windowRow(document).expected.turn; }, /an in-window row records turn \(expected\)/],
  ['a recorded in-window outcome with no turn', (document) => { delete windowRow(document).result.php.turn; }, /an in-window row records turn \(php\)/],
  ['a turn on a row that is not in-window', (document) => { first(document).expected.turn = windowRow(document).expected.turn; }, /only an in-window row records turn \(expected\)/],
  ['an unsupplied-at-park call that runs', (document) => { document.cases.find((row) => row.supersede === 'unsupplied_at_park_resume').expected.ran = [1]; }, /an unsupplied-at-park row expects nothing to run/],
  ['an unsupplied-at-park call sent with other text', (document) => { document.cases.find((row) => row.supersede === 'unsupplied_after_copy_resume').expected.wire_outcomes = ['echo 1']; }, /expects each call's sent answer to be "Tool call was not run because its tool is not offered"/],
  ['a recorded unsupplied-at-park outcome with no wire_outcomes', (document) => { delete document.cases.find((row) => row.supersede === 'unsupplied_at_park_new_message').result.py.wire_outcomes; }, /an unsupplied-at-park row records wire_outcomes \(py\)/],
  ['every language recording an unsupplied-at-park call that ran', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume'); for (const language of ['php', 'ts', 'py']) { row.result[language] = { ...row.result[language], ran: [1], outcomes: ['echo 1'], wire_outcomes: ['echo 1'] }; } }, /php's recorded outcome differs from the pinned expectation[\s\S]*ts's[\s\S]*py's/],
  ['one language recording an unsupplied-at-park call that ran', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_new_message'); row.result.ts = { ...row.result.ts, ran: [1] }; row.agrees = false; }, /ts's recorded outcome differs from the pinned expectation/],
  ['a call denied before it runs that runs everywhere', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); for (const outcome of [row.expected, row.result.php, row.result.ts, row.result.py]) outcome.ran = [1]; }, /a call denied before it runs never runs \(expected\.ran \[1\]\)[\s\S]*\(py\.ran \[1\]\)/],
  ['a call denied in the window that runs everywhere', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); for (const outcome of [row.expected, row.result.php, row.result.ts, row.result.py]) { outcome.ran = [1]; outcome.outcomes = ['echo 1']; } }, /apr-0031: a call denied before it runs never runs \(expected\.ran \[1\]\)[\s\S]*each call is answered with the denial \(py\.outcomes/],
  ['a denial before the run recorded as an approval everywhere', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); for (const outcome of [row.expected, row.result.php, row.result.ts, row.result.py]) outcome.decided = [true]; }, /the denial is the decision the thread records \(expected\.decided \[true\]\)/],
  ['a denial before the run answered with a stored result everywhere', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); for (const outcome of [row.expected, row.result.php, row.result.ts, row.result.py]) outcome.outcomes = ['ok']; }, /each call is answered with the denial \(expected\.outcomes \["ok"\]\)/],
  ['one language recording a run of a call denied in the window', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); row.result.py = { ...row.result.py, free: 1 }; row.agrees = false; }, /py's recorded outcome differs from the pinned expectation/],
  ['an unsupplied-at-park row where another tool runs', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume').expected.free = 1; }, /an unsupplied-at-park row expects no other tool to run/],
  ['an unsupplied-at-park row relabelled out of its pin', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume'); row.supersede = 'altered_copy_after_approval'; }, /the corpus has no unsupplied_at_park_resume row/],
  ['an unsupplied-at-park row emptied of its calls', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume'); row.calls = []; row.rounds = []; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) { outcome.approvals = 0; outcome.outcomes = []; outcome.wire_outcomes = []; } }, /an unsupplied-at-park row has at least one call, or it tests nothing/],
  ['a denied-before-run row emptied of its calls', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); row.calls = []; row.rounds = []; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) { outcome.decided = []; outcome.outcomes = []; } }, /a denied-before-run row has at least one call, or it tests nothing/],
  ['an unsupplied-at-park row recorded as a denial', (document) => { const row = document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) outcome.decided = [false]; }, /an unsupplied-at-park row approves each call, so only the missing tool keeps it from running/],
  ['an in-window denial whose turn stopped awaiting approval', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) if (outcome) outcome.turn = { ...outcome.turn, awaiting_approval: false }; }, /apr-0031: an in-window row's turn is/],
  ['a corpus with no approval-in-the-window row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'approved_in_window'); }, /the corpus has no approved_in_window row/],
  ['a later step added to a host-step row', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume').later = { calls: [{ id: 'l1', name: 'echo', args: { n: 9 } }], result: { id: 'l1', name: 'echo', args: { n: 9 }, result: 'x', approved: [0] }, rounds: [], resumes: 0 }; }, /a pinned host-step, in-window or denial row has no later step/],
  ['an in-window approval recorded otherwise by one language', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); row.result.py = { ...row.result.py, ran: [1, 1] }; row.agrees = false; }, /py's recorded outcome differs from the pinned expectation/],
  ['an approved-in-window call that runs twice everywhere', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) { outcome.ran = [1, 1]; outcome.outcomes = ['ok', 'ok']; } }, /apr-0030: each approved call runs exactly once/],
  ['an approved-in-window row emptied of its calls', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); row.calls = []; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) { outcome.approvals = 0; outcome.ran = []; outcome.decided = []; outcome.outcomes = []; } }, /apr-0030: an approved-in-window row has at least one call/],
  ['an approved-in-window call that runs while recorded denied', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.decided = [false]; }, /apr-0030: each approval is the decision the thread records/],
  ['an approved-in-window call that runs with no approval', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) { outcome.approvals = 0; outcome.free = 1; } }, /apr-0030: the step issues one approval per call[\s\S]*nothing else runs/],
  ['a denial row issuing no approval', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.approvals = 0; }, /apr-0031: the step issues one approval per call/],
  ['later outcomes on a row with no later step', (document) => { document.cases.find((entry) => entry.supersede === 'unsupplied_at_park_resume').expected.later_outcomes = ['forged']; }, /only a row with a later step records later_outcomes \(expected\)/],
  ['a pinned row recording a round refusal', (document) => { const row = document.cases.find((entry) => entry.supersede === 'approved_in_window'); for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.refusals = ['x']; }, /apr-0030: a pinned host-step, in-window or denial row records no round refusals/],
  ['a denial row deciding in a round', (document) => { const row = document.cases.find((entry) => entry.supersede === 'denied_before_run'); row.rounds = [[[0, true]]]; for (const outcome of [row.expected, ...Object.values(row.result ?? {})]) outcome.refusals = [null]; }, /apr-0032: a pinned host-step, in-window or denial row decides in no round/],
  ['a corpus with no denial-in-the-window row', (document) => { document.cases = document.cases.filter((entry) => entry.supersede !== 'denied_in_window'); }, /the corpus has no denied_in_window row/],
]) test(`harness-approval-pairing contract rejects ${name}`, () => {
  const document = fixture(); mutate(document); assert.match(approvalPairingFailures(document).join('\n'), pattern);
});
