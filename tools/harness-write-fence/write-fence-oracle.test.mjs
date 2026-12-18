import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { canonicalJson, judgeWriteFence, validateWriteFence, verdictLines } from './write-fence-oracle.mjs';

const shipped = JSON.parse(fs.readFileSync(new URL('./write-fence-cases.json', import.meta.url), 'utf8'));
const digest = n => 'sha256:' + String(n).repeat(64).slice(0, 64);
const BEFORE = digest(1), B = digest(2), LANDED = digest(3);

// The shipped contract with every language's code and events filled in, so a
// well-formed report can be built for each.
function filled() {
  const spec = structuredClone(shipped);
  for (const row of [...spec.rows, ...spec.controls]) {
    if (!row.announces) continue;
    for (const language of spec.languages) row.announces[language] ??= structuredClone(row.announces.php);
  }
  return spec;
}

function goodReport(spec, language) {
  const report = {};
  for (const row of spec.rows) {
    report[row.id] = {};
    for (const write of row.write) {
      const lost = variant => ({ reached_fence: true, refused: true, code: spec.lease_lost_code, native: { class: 'LeaseLost' }, before: BEFORE, b: variant === 'takeover' ? B : null, after: variant === 'takeover' ? B : BEFORE, events: ['RunFailed'], key_writes: { inside: 0, outside: 0 }, extra: structuredClone(row.expected_by_language?.[language] ?? row.expected), ...(variant === 'takeover' && row.takeover_expected ? { takeover_extra: structuredClone(row.takeover_expected) } : {}) });
      report[row.id][write] = { takeover: lost('takeover'), expiry: lost('expiry'), control: { reached_fence: true, refused: false, before: BEFORE, after: LANDED, events: [...row.announces[language]], key_writes: { inside: 1, outside: 0 }, extra: structuredClone(row.control_expected) } };
    }
    if (row.debit) report[row.id].debit = { reached_fence: true, refused: false, spent_b: 4, spent_after: 4 + row.debit.amount };
  }
  for (const control of spec.controls) {
    if (control.writes) {
      report[control.id] = Object.fromEntries(control.writes.map(write => [write, { refused: false, before: BEFORE, after: LANDED }]));
    } else {
      report[control.id] = { refused: false, flag_set: true, events: [...control.announces[language]] };
    }
  }
  report[spec.refusal_code.id] = { code: spec.lease_lost_code, native: { class: 'LeaseLost' } };
  report[spec.chained_renewal.id] = {
    'chain-completes': { refused: false, code: null, parent_status: 'completed', child_status: 'completed', parent_ttl_ms: 60000, child_calls_ms: [40000, 40000], elapsed_ms: 80000, before: BEFORE, after: LANDED },
    'parent-retaken': { refused: true, code: spec.lease_lost_code, native: { class: 'LeaseLost' }, provider_requests: 0, before: BEFORE, after: BEFORE, holder_lease_before: B, holder_lease_after: B },
    'parent-lapsed': { refused: true, code: spec.lease_lost_code, native: { class: 'LeaseLost' }, provider_requests: 0, before: BEFORE, after: BEFORE },
  };
  report[spec.renewal.id] = {
    'renewed-at-boundaries': { refused: false, code: null, run_status: 'completed', ttl_ms: 1000, elapsed_ms: 2500, boundaries: 4, max_gap_ms: 700, before: BEFORE, after: LANDED },
    stalled: { refused: true, code: spec.lease_lost_code, native: { class: 'LeaseLost' }, ttl_ms: 1000, stalled_ms: 1500, before: BEFORE, after: BEFORE },
    'renew-after-retake': { refused: true, code: spec.lease_lost_code, native: { class: 'LeaseLost' }, holder_lease_before: B, holder_lease_after: B },
  };
  return report;
}

const reports = spec => Object.fromEntries(spec.languages.map(language => [language, goodReport(spec, language)]));

function failsWith(mutate, message, language = 'ts') {
  const spec = filled();
  const all = reports(spec);
  mutate(all[language], spec);
  const verdicts = judgeWriteFence(spec, all);
  assert.notEqual(verdicts[language], null, `${language} should fail`);
  assert.match(verdicts[language].message, message);
  for (const other of spec.languages.filter(entry => entry !== language)) assert.equal(verdicts[other], null, `${other} is still judged on its own report`);
}

test('a complete report passes in every language, and the proof counts every write', () => {
  const spec = filled();
  assert.deepEqual(verdictLines(judgeWriteFence(spec, reports(spec))), spec.languages.map(language => `${language}: WRITE-FENCE PASS`));
  assert.deepEqual(validateWriteFence(spec, reports(spec)), { languages: 3, fencedWrites: 78, debits: 3, controls: 9, refusalCodes: 3, renewals: 9, chainedRenewals: 9 });
});

test('a stale run start writes nothing: after a retake run_b keeps its slot and history and completes; after a lapse the state is as before', () => {
  const spec = filled();
  const row = spec.rows.find(entry => entry.id === 'dw-13');
  assert.deepEqual(row.write, ['begin-run']);
  assert.deepEqual(row.takeover_expected, { b_slot_unchanged: true, b_history_unchanged: true, b_completes: true });
  assert.deepEqual(row.expected, { run_tree_entries_added: 0 });
  assert.deepEqual(row.control_expected, { run_tree_entries_added: 1 });
  failsWith(report => { report['dw-13']['begin-run'].takeover.takeover_extra.b_completes = false; }, /ts\/dw-13\/begin-run\/takeover: run_b must be left as it was and complete; got/);
  failsWith(report => { report['dw-13']['begin-run'].takeover.takeover_extra.b_history_unchanged = false; }, /dw-13\/begin-run\/takeover: run_b must be left as it was and complete/);
  failsWith(report => { delete report['dw-13']['begin-run'].takeover.takeover_extra; }, /dw-13\/begin-run\/takeover: run_b must be left as it was and complete/);
  failsWith(report => { report['dw-13']['begin-run'].expiry.after = LANDED; }, /dw-13\/begin-run\/expiry: the key must hold exactly what it held before A began/);
  failsWith(report => { report['dw-13']['begin-run'].expiry.extra.run_tree_entries_added = 1; }, /dw-13\/begin-run\/expiry: got/);
});

test('a row whose write never reached the fence fails; it does not pass', () => {
  failsWith(report => { report['dw-04'].begin.takeover.reached_fence = false; }, /dw-04\/begin\/takeover: A's write never reached the fence/);
  failsWith(report => { delete report['dw-02'].expire.expiry.reached_fence; }, /dw-02\/expire\/expiry: A's write never reached the fence/);
  failsWith(report => { report['dw-07']['release-held'].control.reached_fence = false; }, /dw-07\/release-held\/control: the control write never reached the fence/);
});

test('a stale write that lands over B, or over the expired state, fails', () => {
  failsWith(report => { report['dw-01'].open.takeover.after = LANDED; }, /dw-01\/open\/takeover: the key must hold exactly what B left/);
  failsWith(report => { report['dw-05']['cancel-held'].expiry.after = LANDED; }, /dw-05\/cancel-held\/expiry: the key must hold exactly what it held before A began/);
  failsWith(report => { report['dw-04'].begin.takeover.b = BEFORE; report['dw-04'].begin.takeover.after = BEFORE; }, /B's write must change the key/);
});

test('every language emits the one lease-lost code, exactly', () => {
  failsWith(report => { report['dw-00'].code = 'LEASE_LOST'; }, /ts\/dw-00\/refusal-code: a lost lease must be refused with exactly session_lock_lost; got LEASE_LOST/);
  failsWith(report => { report['dw-00'].code = 'SESSION_LOCK_LOST'; }, /py\/dw-00\/refusal-code: a lost lease must be refused with exactly session_lock_lost; got SESSION_LOCK_LOST/, 'py');
  failsWith(report => { delete report['dw-00']; }, /php\/dw-00\/refusal-code: no report/, 'php');
  failsWith(report => { report['dw-04'].begin.takeover.code = 'LEASE_LOST'; }, /ts\/dw-04\/begin\/takeover: the refusal must be the lease-lost refusal \(session_lock_lost\); got LEASE_LOST/);
  assert.equal(shipped.lease_lost_code, 'session_lock_lost', 'one code for every language');
});

test('A must be refused, with its language\'s lease-lost refusal', () => {
  failsWith(report => { report['dw-03'].park.takeover.refused = false; }, /dw-03\/park\/takeover: a write whose lease was lost must be refused/);
  failsWith(report => { report['dw-06'].bind.expiry.code = 'session_locked'; }, /dw-06\/bind\/expiry: the refusal must be the lease-lost refusal/);
  const spec = structuredClone(shipped);
  const verdicts = judgeWriteFence(spec, { php: goodReport(filled(), 'php') });
  assert.match(verdicts.py.message, /py: no report|not recorded for py|no lease-lost code is recorded for py/);
});

test('an event announcing A\'s write fails, and a control whose write is not announced fails', () => {
  failsWith(report => { report['dw-02'].complete.takeover.events.push('PendingToolSettled'); }, /dw-02\/complete\/takeover: no event may announce A's write; dispatched PendingToolSettled/);
  failsWith(report => { report['dw-05']['cancel-held'].control.events = []; }, /dw-05\/cancel-held\/control: the landed write must be announced/);
});

test('the row\'s key is written only inside the fence: a write outside it fails, even one that also writes inside', () => {
  failsWith(report => { report['dw-04'].begin.control.key_writes = { inside: 1, outside: 1 }; }, /dw-04\/begin\/control: A wrote the key outside the fence 1 time/);
  failsWith(report => { report['dw-02'].complete.control.key_writes = { inside: 0, outside: 1 }; }, /dw-02\/complete\/control: A wrote the key outside the fence 1 time/);
  failsWith(report => { report['dw-01'].open.control.key_writes = { inside: 0, outside: 0 }; }, /dw-01\/open\/control: the key's change must happen inside the fence's write/);
  failsWith(report => { delete report['dw-07']['task-tool'].control.key_writes; }, /dw-07\/task-tool\/control: the writes to the key inside and outside the fence must be counted/);
  failsWith(report => { report['dw-05']['cancel-held'].takeover.key_writes = { inside: 0, outside: 1 }; }, /dw-05\/cancel-held\/takeover: A wrote the key outside the fence 1 time/);
});

test('the control write must land, and change the key', () => {
  failsWith(report => { report['dw-04'].begin.control.refused = true; }, /dw-04\/begin\/control: the same write with the lease held must land/);
  failsWith(report => { report['dw-10']['undo-commit'].control.after = BEFORE; }, /dw-10\/undo-commit\/control: the same write with the lease held must change the key/);
});

test('a row\'s own observables are checked: a started job, a lost run id, a moved thread link', () => {
  failsWith(report => { report['dw-01'].open.takeover.extra.job_started = 1; }, /dw-01\/open\/takeover: got/);
  failsWith(report => { report['dw-04'].begin.expiry.extra.b_run_present = false; }, /dw-04\/begin\/expiry: got/);
  failsWith(report => { report['dw-06'].bind.takeover.extra.thread_link_unchanged = false; }, /dw-06\/bind\/takeover: got/);
});

test('a row observable a language cannot have is not observed there, and is still required where it exists', () => {
  const dw06 = shipped.rows.find(row => row.id === 'dw-06');
  assert.deepEqual(dw06.expected_by_language?.ts, {}, 'TypeScript keeps no thread link, so dw-06 observes none there');
  assert.deepEqual(dw06.expected_by_language?.py, {}, 'Python keeps no thread link, so dw-06 observes none there');
  assert.equal(dw06.expected_by_language?.php, undefined, 'PHP keeps the thread link, so dw-06 still observes it there');
  failsWith(report => { report['dw-06'].bind.expiry.extra = { thread_link_unchanged: true }; }, /py\/dw-06\/bind\/expiry: got/, 'py');
  assert.equal(typeof dw06.expected_by_language_note, 'string', 'say why a language observes less');
  failsWith(report => { report['dw-06'].bind.takeover.extra = { thread_link_unchanged: false }; }, /ts\/dw-06\/bind\/takeover: got/);
  failsWith(report => { report['dw-06'].bind.takeover.extra = {}; }, /php\/dw-06\/bind\/takeover: got/, 'php');
});

test('the TypeScript events that announce each write it has are recorded', () => {
  const announces = id => [...shipped.rows, ...shipped.controls].find(row => row.id === id).announces.ts;
  for (const id of ['dw-04', 'dw-06', 'dw-07', 'dw-10']) assert.deepEqual(announces(id), [], id);
  assert.deepEqual(announces('dw-08'), ['run.cancel_requested']);
});

test('a stale debit lands and counts; a refused or uncounted one fails', () => {
  failsWith(report => { report['dw-10'].debit.refused = true; }, /dw-10\/debit: a stale debit lands/);
  failsWith(report => { report['dw-10'].debit.spent_after = report['dw-10'].debit.spent_b; }, /dw-10\/debit: the stale debit must add 1/);
});

test('renewal: a turn longer than one TTL completes when renewed at its boundaries', () => {
  const at = 'dw-11/renewed-at-boundaries';
  failsWith(report => { report['dw-11'][at.split('/')[1]].refused = true; }, /dw-11\/renewed-at-boundaries: a turn renewed at every boundary must not be refused/);
  failsWith(report => { report['dw-11']['renewed-at-boundaries'].run_status = 'failed'; }, /dw-11\/renewed-at-boundaries: a turn renewed at every boundary must complete/);
  failsWith(report => { report['dw-11']['renewed-at-boundaries'].elapsed_ms = 900; }, /dw-11\/renewed-at-boundaries: the turn must outlast one TTL in total, or renewal is not exercised/);
  failsWith(report => { report['dw-11']['renewed-at-boundaries'].max_gap_ms = 1000; }, /dw-11\/renewed-at-boundaries: no gap between boundaries may reach the TTL/);
  failsWith(report => { report['dw-11']['renewed-at-boundaries'].boundaries = 1; }, /dw-11\/renewed-at-boundaries: the turn must cross at least two boundaries/);
  failsWith(report => { report['dw-11']['renewed-at-boundaries'].after = BEFORE; }, /dw-11\/renewed-at-boundaries: the turn's rows must land/);
});

test('renewal: a stalled run is refused on its next own write, and writes nothing', () => {
  failsWith(report => { report['dw-11'].stalled.refused = false; }, /dw-11\/stalled: a run stalled past the TTL must be refused on its next own write/);
  failsWith(report => { report['dw-11'].stalled.code = 'run_live'; }, /dw-11\/stalled: .*session_lock_lost/);
  failsWith(report => { report['dw-11'].stalled.stalled_ms = 1000; }, /dw-11\/stalled: the stall must pass the TTL/);
  failsWith(report => { report['dw-11'].stalled.after = LANDED; }, /dw-11\/stalled: the key must hold exactly what it held before/);
});

test('renewal: a renewal after another worker retook the lease is refused, and the holder\'s lease is unchanged', () => {
  failsWith(report => { report['dw-11']['renew-after-retake'].refused = false; }, /dw-11\/renew-after-retake: a renewal after the lease was retaken must be refused/);
  failsWith(report => { report['dw-11']['renew-after-retake'].holder_lease_after = LANDED; }, /dw-11\/renew-after-retake: the new holder's lease must be unchanged/);
  failsWith(report => { delete report['dw-11']['renew-after-retake']; }, /dw-11\/renew-after-retake: no report/);
});

test('chained renewal: a child\'s steps renew every ancestor, so a run longer than the parent\'s TTL completes', () => {
  const dw12 = shipped.chained_renewal;
  assert.equal(dw12.parent_ttl_s, 60);
  assert.deepEqual(dw12.child_calls_s, [40, 40]);
  failsWith(report => { report['dw-12']['chain-completes'].refused = true; }, /dw-12\/chain-completes: a child renewing its ancestors at every step must not be refused/);
  failsWith(report => { report['dw-12']['chain-completes'].parent_status = 'failed'; }, /dw-12\/chain-completes: the parent and the child must both complete/);
  failsWith(report => { report['dw-12']['chain-completes'].child_status = 'failed'; }, /dw-12\/chain-completes: the parent and the child must both complete/);
  failsWith(report => { report['dw-12']['chain-completes'].child_calls_ms = [40000]; }, /dw-12\/chain-completes: the child must make the contract's calls/);
  failsWith(report => { report['dw-12']['chain-completes'].elapsed_ms = 59000; }, /dw-12\/chain-completes: the run must outlast the parent's TTL/);
  failsWith(report => { report['dw-12']['chain-completes'].parent_ttl_ms = 90000; }, /dw-12\/chain-completes: the parent's TTL must be the contract's/);
  failsWith(report => { report['dw-12']['chain-completes'].after = BEFORE; }, /dw-12\/chain-completes: the run's rows must land/);
});

test('chained renewal: a retaken or lapsed parent lease refuses the child\'s next step before anything is sent or written', () => {
  for (const variant of ['parent-retaken', 'parent-lapsed']) {
    failsWith(report => { report['dw-12'][variant].refused = false; }, new RegExp(`dw-12/${variant}: the child's next step must be refused`));
    failsWith(report => { report['dw-12'][variant].code = 'run_live'; }, new RegExp(`dw-12/${variant}: the refusal must be session_lock_lost`));
    failsWith(report => { report['dw-12'][variant].provider_requests = 1; }, new RegExp(`dw-12/${variant}: no provider call may be made`));
    failsWith(report => { report['dw-12'][variant].after = LANDED; }, new RegExp(`dw-12/${variant}: no row may be written`));
  }
  failsWith(report => { report['dw-12']['parent-retaken'].holder_lease_after = LANDED; }, /dw-12\/parent-retaken: the other worker's lease must be kept/);
});

test('a cancel with no lease lands once, and a host write lands', () => {
  failsWith(report => { report['dw-08'].events.push(report['dw-08'].events[0]); }, /dw-08\/cancel-flag: got/);
  failsWith(report => { report['dw-08'].flag_set = false; }, /dw-08\/cancel-flag: got/);
  failsWith(report => { report['dw-09']['restore-capability'].after = BEFORE; }, /dw-09\/restore-capability: a write outside any run must land/);
  failsWith(report => { report['dw-09']['release-tasks'].refused = true; }, /dw-09\/release-tasks: a write outside any run must land/);
});

test('every failing language is reported, and a missing report is a failing verdict', () => {
  const spec = filled();
  const all = reports(spec);
  all.php['dw-04'].begin.takeover.after = LANDED;
  delete all.py;
  const lines = verdictLines(judgeWriteFence(spec, all));
  assert.match(lines[0], /^php: WRITE-FENCE FAIL php\/dw-04\/begin\/takeover/);
  assert.equal(lines[1], 'ts: WRITE-FENCE PASS');
  assert.equal(lines[2], 'py: WRITE-FENCE FAIL py: no report');
  assert.throws(() => validateWriteFence(spec, all), /2 of 3 languages failed/);
});

test('canonical JSON sorts keys at every depth and reads absent as null', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: null }], c: 'x' } }), '{"a":{"c":"x","d":[2,{"y":null,"z":1}]},"b":1}');
  assert.equal(canonicalJson(undefined), 'null');
});
