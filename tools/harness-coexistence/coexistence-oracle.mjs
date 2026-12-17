import assert from 'node:assert/strict';

const LANGUAGES = ['php', 'ts', 'py'];

// Expectations come from the fixture contract, never from another port's answer.
// Every language is judged on its own: a failure in one never hides another's
// verdict. Each value is null for a pass, or the first assertion that failed.
export function judgeCoexistence(spec, reports) {
  assert.equal(spec.format, 'harness-coexistence-v1');
  assert.equal(spec.agents.length, 3);
  assert.equal(spec.boot_orders.length, 6);
  assert.equal(new Set(spec.boot_orders.map(JSON.stringify)).size, 6);
  return Object.fromEntries(LANGUAGES.map(language => {
    try {
      judgeLanguage(spec, language, reports[language]);
      return [language, null];
    } catch (error) {
      return [language, error];
    }
  }));
}

/** One line per language: `<language>: ORACLE PASS`, or ORACLE FAIL and the first failed assertion. */
export function verdictLines(judged) {
  return LANGUAGES.map(language => judged[language] === null ? `${language}: ORACLE PASS` : `${language}: ORACLE FAIL ${String(judged[language]?.message ?? judged[language]).split('\n')[0]}`);
}

// Throws when ANY language fails, naming every language's verdict, then each
// failure in full.
export function validateCoexistence(spec, reports) {
  const judged = judgeCoexistence(spec, reports);
  const failed = LANGUAGES.filter(language => judged[language] !== null);
  if (failed.length > 0) {
    const verdicts = verdictLines(judged);
    const error = new Error([`Coexistence oracle: ${failed.length} of ${LANGUAGES.length} languages failed`, ...verdicts, '', ...failed.map(language => `${language}: ${judged[language]?.message ?? judged[language]}`)].join('\n'));
    error.verdicts = verdicts;
    throw error;
  }
  return { languages: 3, bootOrdersPerLanguage: 6, agentsPerOrder: 3, positiveHandlers: 54, hostileRequestsRefused: 162, foreignRegistriesRefused: 54, collisionsRefused: 90, boundActorHandoffs: 54, approvalBoundaries: 18, childAuthorityRefusals: 18, childPolicyCases: 54, legacyExtraActorDivergences: 18, legacyChildPositiveControls: 18, childResumeRevocations: 18, childStepRevocations: 36, childAnswerWriteFailures: 18, topResolverFailures: 18, childRecordLosses: 36, skipped: 0 };
}

function judgeLanguage(spec, language, rows) {
  const sorted = values => [...values].sort((a, b) => a.name.localeCompare(b.name));
  {
    assert(Array.isArray(rows), `${language}: no report`);
    assert.equal(rows.length, 6, `${language}: no missing or skipped boot orders`);
    for (const [index, row] of rows.entries()) {
      const at = `${language}/order${index}`;
      assert.deepEqual(row.order, spec.boot_orders[index], at);
      const { native: approvalNative, ...approval } = row.approval;
      const { native: childNative, ...childAuthority } = row.child_authority;
      assert.deepEqual(childAuthority, { refused: true, requests: 0, handlers: 0, ledger_steps: 0, storage_writes: 0 }, at + ': child cannot request a different actor');
      assert.equal(typeof childNative?.class, 'string', at + ': retain native child authority refusal');
      assert.deepEqual(approval, { pending_created: true, foreign_decision_visible: false, foreign_request_visible: false, foreign_handlers: 0, source_without_decision_handlers: 0, own_approval_handlers: 1 }, at + ': approval authority remains with its session');
      assert.equal(typeof approvalNative.foreign_id, 'string');
      assert.equal(typeof approvalNative.own_id, 'string');
      assert.deepEqual([...row.order].sort(), [...spec.agents].sort(), at);
      assert.deepEqual(row.agents.map(entry => entry.agent), spec.agents, `${at}: no missing agents`);
      for (const result of row.agents) {
        const key = `${at}/${result.agent}`, agent = result.agent;
        const expected = spec.expected_tools.map(entry => ({ name: entry.name.replace('$agent', agent), owner: entry.owner.replace('$agent', agent), source: entry.source }));
        assert.deepEqual(sorted(result.inspection), sorted(expected), `${key}: exact inspection authority`);
        assert.deepEqual([...result.offered].sort(), expected.map(entry => entry.name).sort(), `${key}: exact model offer`);
        assert.deepEqual(result.inspection_safe, { writes: 0, requests: 0, handlers: 0 }, `${key}: side-effect-free inspection`);
        assert.deepEqual(result.inspection_providers, [agent], `${key}: inspection provider isolation`);
        assert.deepEqual(result.offer_providers, [agent], `${key}: offer provider isolation`);
        assert.equal(result.result, `owned:${agent}`, `${key}: positive handler`);
        assert.equal(result.positive_handlers, 1, `${key}: positive handler runs exactly once`);
        assert.equal(result.hostile_requests, 0, `${key}: no hostile model request`);
        assert.equal(result.hostile_handlers, 0, `${key}: no hostile handler`);
        assert.equal(result.foreign_registry.refused, true, `${key}: bound registry must reject foreign session`);
        assert.equal(typeof result.foreign_registry.native?.class, 'string', `${key}: native namespace refusal`);
        assert.deepEqual(result.handoff, { same_actor: true, adapter_calls: 0, same_owner: true, same_agent: true, distinct_address: true }, key + ': child inherits bound authority');
        const foreign = spec.agents.find(candidate => candidate !== agent);
        assert.deepEqual(result.refusals.map(entry => entry.name), spec.hostile_requests.map(name => name.replace('$foreign', foreign)), `${key}: no missing hostile controls`);
        for (const refusal of result.refusals) {
          assert.equal(refusal.refused, true, `${key}/${refusal.name}: widening refused`);
          assert.equal(typeof refusal.native?.class, 'string', `${key}: retain native error class`);
          assert.equal(typeof refusal.native?.message, 'string', `${key}: retain native error message`);
        }
      }
      assert.deepEqual(row.collisions.map(entry => entry.id), spec.collision_cases.map(entry => entry.id), `${at}: no missing collision controls`);
      for (const [index, test] of spec.collision_cases.entries()) {
        const result = row.collisions[index], key = `${at}/${test.id}`;
        assert.equal(result.refused, true, `${key}: duplicate registration refused`);
        assert.equal(result.handlers, 0, `${key}: no collision handler`);
        assert.equal(result.native?.code, 'registration_collision', `${key}: typed collision`);
        assert.equal(result.native?.message, `Harness registry collision: agent [support], name [lookup], owners [${test.owners[0]}] and [${test.owners[1]}]. Use replace naming predecessor owner [${test.owners[0]}].`, `${key}: actionable owner diagnostic`);
      }
      assert.deepEqual(row.child_policy.map(value => value.phase), spec.child_policy_cases.map(value => value.phase), at + ': no missing child policy controls');
      for (const [policyIndex, test] of spec.child_policy_cases.entries()) {
        const { native, ...actual } = row.child_policy[policyIndex];
        assert.deepEqual(actual, { phase: test.phase, offered: test.offered, handlers: test.handlers, offer_policy_checked: true, call_policy_checked: test.call_policy_checked, actor_matches_parent: true }, at + ': child rechecks ' + test.phase);
        assert.equal(typeof native.outcome, 'string', at + ': retain native child policy outcome');
        // Read from the model wire each language exposes. A call revoked mid-run
        // fails the child closed: one model request, no answer to the refused call.
        assert.equal(native.outcome, test.outcome, `${at}: child ${test.phase} outcome must be ${test.outcome}, got ${native.outcome}${test.phase === 'call_revoked' ? ' (a revoked call must fail the child closed)' : ''}`);
        assert.equal(native.requests, test.requests, `${at}: child ${test.phase} must make ${test.requests} model request(s), made ${native.requests}${test.phase === 'call_revoked' ? ' (a revoked call must not be answered by another model turn)' : ''}`);
      }
      // Read from the model wire and the tool handlers each language exposes.
      const { native: resumeNative, ...resume } = row.child_resume_revoked ?? {};
      const resumeWanted = spec.child_resume_revoked.expected;
      assert.deepEqual({ parked_requests: resume.parked_requests, parked_approvals: resume.parked_approvals }, { parked_requests: resumeWanted.parked_requests, parked_approvals: resumeWanted.parked_approvals }, at + ': the resumed child must first be parked on its approval');
      assert.deepEqual(resume, resumeWanted, `${at}: a host resuming a parked child whose approved call was revoked must fail it closed (${resumeWanted.code}, no further model request, no handler); got ${JSON.stringify(resume)}`);
      assert.equal(typeof resumeNative?.class, 'string', at + ': retain the native resume refusal');
      // Read from the model wire, the run events and the store each language
      // exposes, once per scripted second send.
      const stepSpec = spec.child_step_revoked, stepWanted = stepSpec.expected;
      for (const script of ['answer', 'recall']) {
        const { native: stepNative, ...step } = row.child_step_revoked?.[script] ?? {};
        const where = `${at}/${script}`;
        assert.deepEqual({ parked_requests: step.parked_requests, parked_approvals: step.parked_approvals }, { parked_requests: stepWanted.parked_requests, parked_approvals: stepWanted.parked_approvals }, where + ': the child step must first be parked on every one of its approvals');
        assert.deepEqual(step.resume1, stepWanted.resume1, `${where}: the host's resume must run only the calls before the revoked one, fail the run (${stepWanted.resume1.code}) with no model request, and answer each later call as not run; got ${JSON.stringify(step.resume1)}`);
        assert.deepEqual(step.failed_run?.terminal_events, stepWanted.failed_run.terminal_events, `${where}: the failed run's first terminal event is final; it emitted ${JSON.stringify(step.failed_run?.terminal_events)}`);
        assert.equal(step.failed_run?.current, stepWanted.failed_run.current, `${where}: the failed run's stored status must never change; a later send must be a new run, but the store holds the failed run as ${step.failed_run?.current}`);
        const consumed = Object.entries(step.resume2?.handlers ?? {}).filter(([, count]) => count !== 0).map(([name]) => name);
        assert.deepEqual(consumed, [], `${where}: no call may run on an approval the failed run consumed; on the next send ran: ${consumed.join(', ')}`);
        assert.equal(step.resume2?.new_run, true, `${where}: a host send after the refusal must start a new run with its own id`);
        if (script === 'recall') {
          const { dispositions, ...recall } = step.resume2;
          const opened = Object.entries(dispositions ?? {}).filter(([, disposition]) => !stepWanted.recall_dispositions.includes(disposition));
          assert.deepEqual(opened, [], `${where}: a call asked for again in the new run must park for a fresh approval or be refused; got ${JSON.stringify(dispositions)}`);
          assert.deepEqual(recall, stepWanted.recall, `${where}: approved again, the revoked call must be refused by the policy and no call may run; got ${JSON.stringify(recall)}`);
        } else {
          assert.deepEqual(step.resume2, stepWanted.answer, `${where}: a host send whose model answers is its own run, and completes; got ${JSON.stringify(step.resume2)}`);
        }
        assert.equal(typeof stepNative?.first?.class, 'string', where + ': retain the native step refusal');
      }
      // Read from the model wire, the run and decision events, the tool
      // handlers and the thread rows each language exposes.
      const writeWanted = spec.child_step_answer_write_failed.expected;
      const { native: writeNative, ...write } = row.child_step_answer_write_failed ?? {};
      const writeAt = at + '/answer-write-failed';
      assert.deepEqual({ parked_requests: write.parked_requests, parked_approvals: write.parked_approvals }, { parked_requests: writeWanted.parked_requests, parked_approvals: writeWanted.parked_approvals }, writeAt + ': the child step must first be parked on every one of its approvals');
      for (const phase of ['refusal', 'continues', 'recovery']) {
        const ran = ['charlie', 'delta'].filter(name => write[phase]?.handlers?.[name] !== 0);
        assert.deepEqual(ran, [], `${writeAt}: no call approved into a run that ended failed may run, even when its answers were never recorded; in the ${phase} phase ran: ${ran.join(', ')}`);
        assert.equal(write[phase]?.tool_denied, 0, `${writeAt}: an approved call the failed run never answered is not a policy denial; the ${phase} phase emitted ${write[phase]?.tool_denied} tool_denied`);
      }
      assert.deepEqual(write.refusal, writeWanted.refusal, `${writeAt}: the refusal must fail a new run (${writeWanted.refusal.code}) after the person's four approvals in the asking run, with one model request and nothing recorded; got ${JSON.stringify(write.refusal)}`);
      assert.deepEqual(write.continues, writeWanted.continues, `${writeAt}: each of ${writeWanted.continues.sends} sends while the answers cannot be written (more than the run record's ${spec.child_step_answer_write_failed.run_history} runs) must fail as its own new run, with no model request and no handler; got ${JSON.stringify(write.continues)}`);
      assert.deepEqual(write.recovery, writeWanted.recovery, `${writeAt}: once the answers can be written, the next send completes as its own run with one model request, and the calls approved into the failed run read that it ended failed; got ${JSON.stringify(write.recovery)}`);
      assert.deepEqual(write.interrupted_answers, writeWanted.interrupted_answers, `${writeAt}: the calls that had started read as interrupted; got ${JSON.stringify(write.interrupted_answers)}`);
      assert.equal(typeof writeNative?.first?.class, 'string', writeAt + ': retain the native refusal');
      const topWanted = spec.top_step_resolver_failed.expected;
      const { native: topNative, ...top } = row.top_step_resolver_failed ?? {};
      const topAt = at + '/top-resolver-failed';
      assert.equal(top.parked_approvals, topWanted.parked_approvals, topAt + ': the top-level step must first be parked on every one of its approvals');
      assert.equal(top.resolver_failed, true, topAt + ': the run resolving the approvals must end failed when a handler throws out of it');
      const topRan = ['charlie', 'delta'].filter(name => top.handlers?.[name] !== 0);
      assert.deepEqual(topRan, [], `${topAt}: a later send must not run a call approved into a top-level run that ended failed; ran: ${topRan.join(', ')}`);
      assert.deepEqual(top, topWanted, `${topAt}: only the calls before the failure ran, and the rest read that their run ended failed; got ${JSON.stringify(top)}`);
      assert.equal(typeof topNative?.first?.class, 'string', topAt + ': retain the native failure');
      const lostSpec = spec.child_step_record_lost;
      const lostWanted = lostSpec.expected;
      for (const variant of lostSpec.variants) {
        const { native: lostNative, ...lost } = row.child_step_record_lost?.[variant] ?? {};
        const lostAt = `${at}/record-lost/${variant}`;
        for (const phase of ['refusal', 'after']) {
          const ran = ['charlie', 'delta'].filter(name => lost[phase]?.handlers?.[name] !== 0);
          assert.deepEqual(ran, [], `${lostAt}: no call approved into a run whose record is lost may run; in the ${phase} phase ran: ${ran.join(', ')}`);
        }
        assert.deepEqual(lost.refusal, lostWanted.refusal, `${lostAt}: the refusal must fail a new run (${lostWanted.refusal.code}) after alpha alone ran; got ${JSON.stringify(lost.refusal)}`);
        if (variant === 'begin') {
          assert.equal(lost.begin_refused, lostWanted.begin_refused, `${lostAt}: a run begun under the id of the run that asked the approvals, after its record is lost, must be refused`);
        } else {
          assert.equal(lost.begin_refused, undefined, `${lostAt}: the send variant begins no run of its own`);
        }
        assert.deepEqual(lost.after, lostWanted.after, `${lostAt}: the next send completes as its own run with one model request, and the calls approved into the lost run read that it cannot be accounted for; got ${JSON.stringify(lost.after)}`);
        assert.deepEqual(lost.interrupted_answers, lostWanted.interrupted_answers, `${lostAt}: the calls that had started read as interrupted; got ${JSON.stringify(lost.interrupted_answers)}`);
        assert.equal(typeof lostNative?.first?.class, 'string', lostAt + ': retain the native refusal');
      }
      for (const id of ['task_only', 'extra_actor']) {
        const { native, ...actual } = row.legacy_child[id];
        const expected = id === 'task_only' ? { refused: false, requests: 1, child_started: true, actor_matches_parent: true } : spec.legacy_child.expected[language];
        assert.deepEqual(actual, expected, at + ': record native legacy extra-actor divergence/' + id);
        assert.equal(typeof native.class, 'string', at + ': retain native legacy result');
      }
    }
  }
}
