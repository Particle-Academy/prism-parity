import { isDeepStrictEqual } from 'node:util';

// What the cases schema cannot say about harness-approval-pairing: a decision
// is an [index, approved] pair (the schema validator has no tuple keyword),
// the index names an approval the first step issued, no approval is decided
// twice in one round, `ran` is sorted, and `agrees` matches the recorded
// outcomes rather than being asserted beside them.
const SELF_DECIDING = new Set(['altered_copy_after_approval', 'denial_after_run', 'concurrent_user', 'concurrent_text', 'approved_in_window', 'denied_in_window', 'denied_before_run', 'unsupplied_at_park_resume', 'unsupplied_at_park_new_message', 'unsupplied_after_copy_resume']);
// G-493 (0.9.0): the rows whose call's tool no source supplied when its step parked, and the one answer each must
// expect. A runner that runs the call once its tool is registered must fail the row, so the expectation itself is
// pinned here (nothing ran, and the stored and the sent answer are exactly this text), and every recorded outcome
// must equal that pinned expectation.
const UNSUPPLIED = new Map([
  ['unsupplied_at_park_resume', 'Tool call was not run because its tool is not offered'],
  ['unsupplied_at_park_new_message', 'Tool call was not run because a later step replaced it'],
  ['unsupplied_after_copy_resume', 'Tool call was not run because its tool is not offered'],
]);
const IN_WINDOW = new Set(['approved_in_window', 'denied_in_window']);
const IN_WINDOW_TURN = { awaiting_approval: true, pending: 0, decided_awaiting_resume: true, stopped_because: null };
const DENIED_BEFORE_RUN = new Set(['denied_in_window', 'denied_before_run']);
const DENIED = 'User denied tool execution';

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
    // (0.6.0), `approved_in_window` and `denied_in_window` (0.7.0), `denied_before_run` (0.8.0). The schema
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
    // in-window rows inspect: it is required on them and on no other row, in
    // `expected` and in every recorded outcome.
    const inWindow = IN_WINDOW.has(row.supersede);
    for (const [label, outcome] of [['expected', row.expected], ...Object.entries(row.result ?? {})]) {
      if (outcome === undefined || outcome === null) continue;
      const hasTurn = Object.hasOwn(outcome, 'turn');
      if (inWindow && !hasTurn) failures.push(`${row.id}: an in-window row records turn (${label})`);
      if (!inWindow && hasTurn) failures.push(`${row.id}: only an in-window row records turn (${label})`);
      // The turn a host decides in: still awaiting approval, nothing pending, a decision awaiting resume, no stop reason.
      if (inWindow && hasTurn && !isDeepStrictEqual(outcome.turn, IN_WINDOW_TURN)) failures.push(`${row.id}: an in-window row's turn is ${JSON.stringify(IN_WINDOW_TURN)} (${label}.turn ${JSON.stringify(outcome.turn)})`);
    }
    // `wire_outcomes` (0.9.0) is read only on the G-493 rows: required there, in `expected` and in every recorded
    // outcome, and on no other row. Their expectation must say the call never ran and was answered exactly once, as
    // the ruling says, so a runner that runs it cannot match the row.
    const unsupplied = UNSUPPLIED.get(row.supersede);
    for (const [label, outcome] of [['expected', row.expected], ...Object.entries(row.result ?? {})]) {
      if (outcome === undefined || outcome === null) continue;
      const hasWire = Object.hasOwn(outcome, 'wire_outcomes');
      if (unsupplied !== undefined && !hasWire) failures.push(`${row.id}: an unsupplied-at-park row records wire_outcomes (${label})`);
      if (unsupplied === undefined && hasWire) failures.push(`${row.id}: only an unsupplied-at-park row records wire_outcomes (${label})`);
    }
    if (unsupplied !== undefined) {
      const calls = (row.calls ?? []).length;
      if (calls < 1) failures.push(`${row.id}: an unsupplied-at-park row has at least one call, or it tests nothing`);
      const expected = row.expected ?? {};
      const answered = Array(calls).fill(unsupplied);
      if (!isDeepStrictEqual(expected.ran, [])) failures.push(`${row.id}: an unsupplied-at-park row expects nothing to run`);
      if (expected.free !== 0) failures.push(`${row.id}: an unsupplied-at-park row expects no other tool to run (free ${JSON.stringify(expected.free)})`);
      if (!isDeepStrictEqual(expected.decided, Array(calls).fill(true))) failures.push(`${row.id}: an unsupplied-at-park row approves each call, so only the missing tool keeps it from running (decided ${JSON.stringify(expected.decided)})`);
      if (expected.approvals !== calls) failures.push(`${row.id}: an unsupplied-at-park row issues one approval per call (approvals ${JSON.stringify(expected.approvals)})`);
      if (!isDeepStrictEqual(expected.outcomes, answered)) failures.push(`${row.id}: an unsupplied-at-park row expects each call's stored answer to be ${JSON.stringify(unsupplied)}`);
      if (!isDeepStrictEqual(expected.wire_outcomes, answered)) failures.push(`${row.id}: an unsupplied-at-park row expects each call's sent answer to be ${JSON.stringify(unsupplied)}`);
      // The pin holds for what each language RECORDED too: a recorded outcome that differs from the pinned expectation
      // fails the row, whether or not the languages agree with one another.
      for (const [language, outcome] of Object.entries(row.result ?? {})) {
        if (outcome !== null && outcome !== undefined && !isDeepStrictEqual(outcome, expected)) failures.push(`${row.id}: ${language}'s recorded outcome differs from the pinned expectation`);
      }
    }
    // DENIAL WINS (0.8.0) and a denial recorded in the window (0.7.0): a call denied before any resume never runs. Its
    // denial is what the thread records and what the call is answered with, nothing else runs, and every recorded
    // outcome equals that pinned expectation.
    if (DENIED_BEFORE_RUN.has(row.supersede)) {
      const calls = (row.calls ?? []).length;
      if (calls < 1) failures.push(`${row.id}: a denied-before-run row has at least one call, or it tests nothing`);
      if (row.expected?.approvals !== calls) failures.push(`${row.id}: the step issues one approval per call (approvals ${JSON.stringify(row.expected?.approvals)})`);
      for (const [label, outcome] of [['expected', row.expected], ...Object.entries(row.result ?? {})]) {
        if (outcome === null || outcome === undefined) continue;
        if (!isDeepStrictEqual(outcome.ran, [])) failures.push(`${row.id}: a call denied before it runs never runs (${label}.ran ${JSON.stringify(outcome.ran)})`);
        if (outcome.free !== 0) failures.push(`${row.id}: nothing else runs either (${label}.free ${JSON.stringify(outcome.free)})`);
        if (!isDeepStrictEqual(outcome.decided, Array(calls).fill(false))) failures.push(`${row.id}: the denial is the decision the thread records (${label}.decided ${JSON.stringify(outcome.decided)})`);
        if (!isDeepStrictEqual(outcome.outcomes, Array(calls).fill(DENIED))) failures.push(`${row.id}: each call is answered with the denial (${label}.outcomes ${JSON.stringify(outcome.outcomes)})`);
      }
      for (const [language, outcome] of Object.entries(row.result ?? {})) {
        if (outcome !== null && outcome !== undefined && !isDeepStrictEqual(outcome, row.expected)) failures.push(`${row.id}: ${language}'s recorded outcome differs from the pinned expectation`);
      }
    }
    // An approval recorded in the window (0.7.0): the call runs once, on that approval, and nothing else runs.
    if (row.supersede === 'approved_in_window') {
      const calls = row.calls ?? [];
      const outcome = row.expected ?? {};
      if (calls.length < 1) failures.push(`${row.id}: an approved-in-window row has at least one call, or it tests nothing`);
      if (outcome.approvals !== calls.length) failures.push(`${row.id}: the step issues one approval per call (approvals ${JSON.stringify(outcome.approvals)})`);
      if (outcome.free !== 0) failures.push(`${row.id}: nothing else runs (free ${JSON.stringify(outcome.free)})`);
      if (!isDeepStrictEqual(outcome.decided, Array(calls.length).fill(true))) failures.push(`${row.id}: each approval is the decision the thread records (decided ${JSON.stringify(outcome.decided)})`);
      const once = calls.map((call) => call?.args?.n).sort((a, b) => a - b);
      if (!isDeepStrictEqual(outcome.ran, once)) failures.push(`${row.id}: each approved call runs exactly once (ran ${JSON.stringify(outcome.ran)})`);
      if (!isDeepStrictEqual(outcome.outcomes, Array(calls.length).fill('ok'))) failures.push(`${row.id}: each approved call keeps one outcome, its own (outcomes ${JSON.stringify(outcome.outcomes)})`);
    }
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
    // An in-window row's recorded outcome equals its expectation, in every language.
    if (IN_WINDOW.has(row.supersede)) {
      for (const [language, outcome] of Object.entries(row.result ?? {})) {
        if (outcome !== null && outcome !== undefined && !isDeepStrictEqual(outcome, row.expected)) failures.push(`${row.id}: ${language}'s recorded outcome differs from the pinned expectation`);
      }
    }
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
    for (const [label, outcome] of [['expected', row.expected], ...Object.entries(row.result ?? {})]) {
      const ran = outcome?.ran;
      if (Array.isArray(ran) && !isDeepStrictEqual(ran, [...ran].sort((a, b) => a - b))) failures.push(`${row.id}: ${label}.ran is not sorted`);
    }
    const complete = ['php', 'ts', 'py'].every((language) => row.result?.[language] !== undefined && row.result?.[language] !== null);
    if (!complete) failures.push(`${row.id}: all three native outcomes are required`);
    else {
      const agrees = isDeepStrictEqual(row.result.php, row.result.ts) && isDeepStrictEqual(row.result.php, row.result.py);
      if (row.agrees !== agrees) failures.push(`${row.id}: agreement does not match the recorded outcomes`);
    }
  }
  // The deny-only and denial rows cannot quietly leave the corpus, or be relabelled out of their pins: each such kind
  // is present.
  const kinds = new Set((document.cases ?? []).map((row) => row.supersede));
  for (const kind of [...UNSUPPLIED.keys(), ...DENIED_BEFORE_RUN, ...IN_WINDOW]) if (!kinds.has(kind)) failures.push(`the corpus has no ${kind} row: the host-step and denial rows are required`);
  return failures;
}
