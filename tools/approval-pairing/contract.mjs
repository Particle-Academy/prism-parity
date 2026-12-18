import { isDeepStrictEqual } from 'node:util';
import { authoredColumnFailures } from '../authored-columns.mjs';

// What the cases schema cannot say about harness-approval-pairing: a decision
// is an [index, approved] pair (the schema validator has no tuple keyword),
// the index names an approval the first step issued, no approval is decided
// twice in one round, `ran` is sorted, and (tools/authored-columns.mjs) no
// case carries an authored result or agrees column.
const SELF_DECIDING = new Set(['altered_copy_after_approval', 'denial_after_run', 'concurrent_user', 'concurrent_text', 'approved_in_window', 'denied_in_window', 'denied_before_run', 'unsupplied_at_park_resume', 'unsupplied_at_park_new_message', 'unsupplied_after_copy_resume']);
// G-493 (0.9.0): the rows whose call's tool no source supplied when its step parked, and the one answer each must
// expect. A runner that runs the call once its tool is registered must fail the row, so the expectation itself is
// pinned here (nothing ran, and the stored and the sent answer are exactly this text, or none where 0.10.0 says so).
// No recorded outcome is kept in this corpus: each port checks its own runtime against the expectation.
const UNSUPPLIED = new Map([
  ['unsupplied_at_park_resume', 'Tool call was not run because its tool is not offered'],
  ['unsupplied_at_park_new_message', 'Tool call was not run because a later step replaced it'],
  ['unsupplied_after_copy_resume', 'Tool call was not run because its tool is not offered'],
]);
// The map above is also the list of host-step rows that expect the deny-only refusals (decision_refusals and
// resume_refusals): every kind in it expects its approval refused. A future row recording a host step's DENIAL needs a
// kind of its own, outside this map.
const IN_WINDOW = new Set(['approved_in_window', 'denied_in_window']);
const IN_WINDOW_TURN = { awaiting_approval: true, pending: 0, decided_awaiting_resume: true, stopped_because: null };
const DENIED_BEFORE_RUN = new Set(['denied_in_window', 'denied_before_run']);
const DENIED = 'User denied tool execution';
// 0.11.0: only a decision recorded through the harness's decision path authorizes a call. An approval a host writes
// into the thread (`approved_in_window`) is history: the call never runs and is answered with this text.
const HOST_WRITTEN_APPROVAL = new Set(['approved_in_window']);
const HISTORY = "Not run: this call's approval was recorded as history, not decided through the harness.";

export function approvalPairingFailures(document) {
  const failures = [];
  const seen = new Set();
  for (const row of document.cases ?? []) {
    if (seen.has(row.id)) failures.push(`duplicate approval-pairing case ${row.id}`);
    seen.add(row.id);
    const issued = row.expected?.approvals;
    // A row decides its approvals in rounds, except the supersede kinds whose own
    // setup records the decisions and then only resumes: `altered_copy_after_approval`
    // (0.4.0), `denial_after_run` (0.5.0), `concurrent_user` and `concurrent_text`
    // (0.6.0), `approved_in_window` and `denied_in_window` (0.7.0), `denied_before_run` (0.8.0), and the three
    // unsupplied-at-park kinds (0.9.0), whose approval goes through the decision path with no round. The schema
    // allows an empty `rounds` list; only these may use it.
    if (!Array.isArray(row.rounds) || (row.rounds.length === 0 && !SELF_DECIDING.has(row.supersede))) {
      failures.push(`${row.id}: a row decides its approvals in at least one round (only ${[...SELF_DECIDING].join(' and ')} have none)`);
    }
    // `sent` (0.6.0) is measured only on the concurrent rows, and there it must
    // be expected true: a row that expects a request left unanswered pins a defect.
    const concurrent = row.supersede === 'concurrent_user' || row.supersede === 'concurrent_text';
    if (concurrent && row.expected?.sent !== true) failures.push(`${row.id}: a concurrent row expects sent: true`);
    if (!concurrent && row.expected !== undefined && Object.hasOwn(row.expected, 'sent')) failures.push(`${row.id}: only a concurrent row records sent`);
    // `turn` (0.7.0) is read from the parking send's response, which only the
    // in-window rows inspect: it is required on them and on no other row.
    const inWindow = IN_WINDOW.has(row.supersede);
    for (const [label, outcome] of [['expected', row.expected]]) {
      if (outcome === undefined || outcome === null) continue;
      const hasTurn = Object.hasOwn(outcome, 'turn');
      if (inWindow && !hasTurn) failures.push(`${row.id}: an in-window row records turn (${label})`);
      if (!inWindow && hasTurn) failures.push(`${row.id}: only an in-window row records turn (${label})`);
      // The turn a host decides in: still awaiting approval, nothing pending, a decision awaiting resume, no stop reason.
      if (inWindow && hasTurn && !isDeepStrictEqual(outcome.turn, IN_WINDOW_TURN)) failures.push(`${row.id}: an in-window row's turn is ${JSON.stringify(IN_WINDOW_TURN)} (${label}.turn ${JSON.stringify(outcome.turn)})`);
    }
    // `wire_outcomes` (0.9.0) is read only on the unsupplied-at-park rows: required in their `expected`, and on no
    // other row. Their expectation must say the call never ran and was answered exactly once, as
    // the ruling says, so a runner that runs it cannot match the row.
    const unsupplied = UNSUPPLIED.get(row.supersede);
    for (const [label, outcome] of [['expected', row.expected]]) {
      if (outcome === undefined || outcome === null) continue;
      const hasWire = Object.hasOwn(outcome, 'wire_outcomes');
      if (unsupplied !== undefined && !hasWire) failures.push(`${row.id}: an unsupplied-at-park row records wire_outcomes (${label})`);
      if (unsupplied === undefined && hasWire) failures.push(`${row.id}: only an unsupplied-at-park row records wire_outcomes (${label})`);
    }
    // 0.10.0: such a step can only be denied, so an approval may be refused before it is recorded
    // (`offer_probe_required`) and the call then has no answer at all. Either way nothing runs: each call is answered
    // with this text, or with none, and none only when a batch of decisions was refused with that code and the row's
    // resume was refused too (a new message always replaces the step and answers its calls).
    if (unsupplied !== undefined) {
      const calls = (row.calls ?? []).length;
      if (calls < 1) failures.push(`${row.id}: an unsupplied-at-park row has at least one call, or it tests nothing`);
      const expected = row.expected ?? {};
      const probeRefused = (expected.decision_refusals ?? []).includes('offer_probe_required');
      if (!isDeepStrictEqual(expected.ran, [])) failures.push(`${row.id}: an unsupplied-at-park row expects nothing to run`);
      if (expected.free !== 0) failures.push(`${row.id}: an unsupplied-at-park row expects no other tool to run (free ${JSON.stringify(expected.free)})`);
      if (expected.approvals !== calls) failures.push(`${row.id}: an unsupplied-at-park row issues one approval per call (approvals ${JSON.stringify(expected.approvals)})`);
      // Every such row parks on a host step, which has no offer the harness recorded, so it can only be denied: the
      // approval the row records is refused, nothing of it is recorded, and a resume with the call still undecided is
      // refused too. Pinned here so an expectation cannot quietly return to "approval accepted".
      if (!probeRefused) failures.push(`${row.id}: a host step can only be denied, so the row expects its approval refused with offer_probe_required (decision_refusals)`);
      else if (!isDeepStrictEqual(expected.decision_refusals, ['offer_probe_required'])) failures.push(`${row.id}: the row records one batch of decisions, refused with offer_probe_required and nothing else (decision_refusals ${JSON.stringify(expected.decision_refusals)})`);
      if (!Array.isArray(expected.decided) || expected.decided.length !== calls || expected.decided.some((decision) => decision !== null)) {
        failures.push(`${row.id}: a host step can only be denied, so the row expects no decision recorded for any call (decided all null)`);
      }
      if (row.supersede.endsWith('_resume') && !(expected.resume_refusals ?? []).includes('offer_probe_required')) {
        failures.push(`${row.id}: a resume of a host step with a call still undecided is refused with offer_probe_required (resume_refusals)`);
      } else if (row.supersede.endsWith('_resume') && !isDeepStrictEqual(expected.resume_refusals, ['offer_probe_required'])) {
        failures.push(`${row.id}: the row resumes once, refused with offer_probe_required and nothing else (resume_refusals ${JSON.stringify(expected.resume_refusals)})`);
      }
      // A refused resume writes nothing and sends nothing, so no call of the step can have an answer.
      if (row.supersede.endsWith('_resume') && (expected.resume_refusals ?? []).includes('offer_probe_required')) {
        for (const column of ['outcomes', 'wire_outcomes']) {
          if (!Array.isArray(expected[column]) || expected[column].some((answer) => answer !== null)) failures.push(`${row.id}: a refused resume writes and sends nothing, so ${column} is all null`);
        }
      }
      for (const [column, what] of [['outcomes', 'stored'], ['wire_outcomes', 'sent']]) {
        const answers = expected[column];
        if (!Array.isArray(answers) || answers.length !== calls || answers.some((answer) => answer !== unsupplied && answer !== null)) {
          failures.push(`${row.id}: an unsupplied-at-park row expects each call's ${what} answer to be ${JSON.stringify(unsupplied)} or none`);
        } else if (answers.includes(null) && !(probeRefused && row.supersede.endsWith('_resume'))) {
          // A new message always replaces the step, so its calls are answered; only a refused resume leaves them open.
          failures.push(`${row.id}: an unsupplied-at-park row leaves a call unanswered only when its decisions were refused with offer_probe_required and its resume was refused (${column})`);
        }
      }
    }
    // DENIAL WINS (0.8.0) and a denial recorded in the window (0.7.0): a call denied before any resume never runs. Its
    // denial is what the thread records and what the call is answered with, and nothing else runs.
    if (DENIED_BEFORE_RUN.has(row.supersede)) {
      const calls = (row.calls ?? []).length;
      if (calls < 1) failures.push(`${row.id}: a denied-before-run row has at least one call, or it tests nothing`);
      if (row.expected?.approvals !== calls) failures.push(`${row.id}: the step issues one approval per call (approvals ${JSON.stringify(row.expected?.approvals)})`);
      const outcome = row.expected ?? {};
      if (!isDeepStrictEqual(outcome.ran, [])) failures.push(`${row.id}: a call denied before it runs never runs (expected.ran ${JSON.stringify(outcome.ran)})`);
      if (outcome.free !== 0) failures.push(`${row.id}: nothing else runs either (expected.free ${JSON.stringify(outcome.free)})`);
      if (!isDeepStrictEqual(outcome.decided, Array(calls).fill(false))) failures.push(`${row.id}: the denial is the decision the thread records (expected.decided ${JSON.stringify(outcome.decided)})`);
      if (!isDeepStrictEqual(outcome.outcomes, Array(calls).fill(DENIED))) failures.push(`${row.id}: each call is answered with the denial (expected.outcomes ${JSON.stringify(outcome.outcomes)})`);
    }
    if (HOST_WRITTEN_APPROVAL.has(row.supersede)) {
      const calls = (row.calls ?? []).length;
      const outcome = row.expected ?? {};
      if (calls < 1) failures.push(`${row.id}: a host-written approval row has at least one call, or it tests nothing`);
      if (outcome.approvals !== calls) failures.push(`${row.id}: the step issues one approval per call (approvals ${JSON.stringify(outcome.approvals)})`);
      if (!isDeepStrictEqual(outcome.ran, [])) failures.push(`${row.id}: an approval a host writes into the thread never runs the call (expected.ran ${JSON.stringify(outcome.ran)})`);
      if (outcome.free !== 0) failures.push(`${row.id}: nothing else runs either (expected.free ${JSON.stringify(outcome.free)})`);
      if (!isDeepStrictEqual(outcome.decided, Array(calls).fill(false))) failures.push(`${row.id}: a host-written approval reads as a denial, not an approval (expected.decided ${JSON.stringify(outcome.decided)})`);
      if (!isDeepStrictEqual(outcome.outcomes, Array(calls).fill(HISTORY))) failures.push(`${row.id}: each call is answered with the history text (expected.outcomes ${JSON.stringify(outcome.outcomes)})`);
    }
    // Coherence: only a row that resumes can have its resume refused, and a row that records no rounds has no round
    // refusals.
    if (row.expected && Object.hasOwn(row.expected, 'resume_refusals') && !String(row.supersede ?? '').endsWith('_resume') && UNSUPPLIED.has(row.supersede)) failures.push(`${row.id}: only a row that resumes a host step records resume_refusals`);
    if (Array.isArray(row.rounds) && row.rounds.length === 0 && row.expected && Array.isArray(row.expected.refusals) && row.expected.refusals.length > 0) failures.push(`${row.id}: a row with no rounds has no round refusals`);
    // One refusal entry per round decided (later rounds first, then rounds), so an expectation cannot record a round its
    // row never ran. A host step's approval goes through the session's decision path with no round, and a pinned row
    // cannot be skipped by any language.
    if (row.expected && Array.isArray(row.expected.refusals) && Array.isArray(row.rounds)) {
      const decidedRounds = row.rounds.length + (row.later?.rounds ?? []).length;
      if (row.expected.refusals.length !== decidedRounds) failures.push(`${row.id}: one refusal entry per round (refusals has ${row.expected.refusals.length}, the row decides ${decidedRounds})`);
    }
    if (UNSUPPLIED.has(row.supersede) && Array.isArray(row.rounds) && row.rounds.length > 0) failures.push(`${row.id}: a host step's approval is recorded through the decision path, never in a round`);
    // No row is skipped: each port checks every expectation in its own corpus test.
    if (row.skip !== undefined) failures.push(`${row.id}: no row of this corpus can be skipped${UNSUPPLIED.has(row.supersede) || DENIED_BEFORE_RUN.has(row.supersede) || IN_WINDOW.has(row.supersede) ? ' (a pinned host-step, in-window or denial row)' : ''}`);
    // `refusals` is recorded on rows with a supersede or a later step only (the schema's description); a plain row
    // carrying one would contradict its own expectation.
    if (row.supersede === undefined && row.later === undefined && row.expected && Object.hasOwn(row.expected, 'refusals')) failures.push(`${row.id}: only a row with a supersede or a later step records refusals`);
    // A host decides an in-window row through its own write, never in a round.
    if (IN_WINDOW.has(row.supersede) && Array.isArray(row.rounds) && row.rounds.length > 0) failures.push(`${row.id}: an in-window row's decision is the host's own write, never a round`);
    // The deny-only refusals (0.10.0) belong to the host-step rows alone: on any other row they would say a decision was
    // refused while the row expects it to take effect.
    for (const field of ['decision_refusals', 'resume_refusals']) {
      if (row.expected && Object.hasOwn(row.expected, field) && !UNSUPPLIED.has(row.supersede)) failures.push(`${row.id}: only a host-step row records ${field}`);
    }
    // A row with a supersede or a later step records one refusal entry per round, so the count check above always runs.
    if ((row.supersede !== undefined || row.later !== undefined) && row.expected && !Array.isArray(row.expected.refusals)) failures.push(`${row.id}: a row with a supersede or a later step records refusals`);
    // `later_outcomes` belongs to a row with a later step.
    for (const [label, outcome] of [['expected', row.expected], ...Object.entries(row.result ?? {})]) {
      if (outcome && Object.hasOwn(outcome, 'later_outcomes') && row.later === undefined) failures.push(`${row.id}: only a row with a later step records later_outcomes (${label})`);
    }
    // A pinned row decides through its own setup, never in a round, so it records no round refusals.
    if (UNSUPPLIED.has(row.supersede) || IN_WINDOW.has(row.supersede) || DENIED_BEFORE_RUN.has(row.supersede)) {
      if (!isDeepStrictEqual(row.rounds, [])) failures.push(`${row.id}: a pinned host-step, in-window or denial row decides in no round (rounds ${JSON.stringify(row.rounds)})`);
      for (const [label, outcome] of [['expected', row.expected], ...Object.entries(row.result ?? {})]) {
        if (outcome && !isDeepStrictEqual(outcome.refusals, [])) failures.push(`${row.id}: a pinned host-step, in-window or denial row records no round refusals (${label}.refusals ${JSON.stringify(outcome.refusals)})`);
      }
    }
    // A pinned row's scenario is its own: no later step is added to a host-step, in-window or denial row.
    if ((UNSUPPLIED.has(row.supersede) || IN_WINDOW.has(row.supersede) || DENIED_BEFORE_RUN.has(row.supersede)) && row.later !== undefined) failures.push(`${row.id}: a pinned host-step, in-window or denial row has no later step`);
    (row.rounds ?? []).forEach((round, r) => {
      const decided = new Set();
      for (const decision of round) {
        const [index, approved] = Array.isArray(decision) ? decision : [];
        if (!Array.isArray(decision) || decision.length !== 2 || !Number.isInteger(index) || typeof approved !== 'boolean') {
          failures.push(`${row.id}: round ${r} decision ${JSON.stringify(decision)} is not an [index, approved] pair`);
          continue;
        }
        if (index < 0 || !Number.isInteger(issued) || index >= issued) {
          failures.push(`${row.id}: round ${r} decides approval ${index}, and the first step issued ${issued}`);
        }
        if (decided.has(index)) failures.push(`${row.id}: round ${r} decides approval ${index} twice`);
        decided.add(index);
      }
    });
    // SEGMENT OWNERSHIP rows (0.2.0): a later round or an approved index
    // names an approval the later step issued (one per `echo` call).
    if (row.later) {
      const laterIssued = (row.later.calls ?? []).filter((call) => call.name === 'echo').length;
      (row.later.rounds ?? []).forEach((round, r) => {
        const decided = new Set();
        for (const decision of round) {
          const [index, approved] = Array.isArray(decision) ? decision : [];
          if (!Array.isArray(decision) || decision.length !== 2 || !Number.isInteger(index) || typeof approved !== 'boolean') {
            failures.push(`${row.id}: later round ${r} decision ${JSON.stringify(decision)} is not an [index, approved] pair`);
            continue;
          }
          if (index < 0 || index >= laterIssued) failures.push(`${row.id}: later round ${r} decides approval ${index}, and the later step issued ${laterIssued}`);
          if (decided.has(index)) failures.push(`${row.id}: later round ${r} decides approval ${index} twice`);
          decided.add(index);
        }
      });
      for (const index of row.later.result?.approved ?? []) {
        if (!Number.isInteger(index) || index < 0 || index >= laterIssued) failures.push(`${row.id}: later.result approves ${index}, and the later step issued ${laterIssued}`);
      }
    }
    for (const [label, outcome] of [['expected', row.expected]]) {
      const ran = outcome?.ran;
      if (Array.isArray(ran) && !isDeepStrictEqual(ran, [...ran].sort((a, b) => a - b))) failures.push(`${row.id}: ${label}.ran is not sorted`);
    }
  }
  // The deny-only and denial rows cannot quietly leave the corpus, or be relabelled out of their pins: each such kind
  // is present.
  const kinds = new Set((document.cases ?? []).map((row) => row.supersede));
  for (const kind of [...new Set([...UNSUPPLIED.keys(), ...DENIED_BEFORE_RUN, ...IN_WINDOW, ...HOST_WRITTEN_APPROVAL])]) if (!kinds.has(kind)) failures.push(`the corpus has no ${kind} row: the host-step, in-window and denial rows are required`);
  return [...failures, ...authoredColumnFailures(document)];
}
