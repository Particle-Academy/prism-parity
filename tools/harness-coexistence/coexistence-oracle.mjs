import assert from 'node:assert/strict';

// Expectations come from the fixture contract, never from another port's answer.
export function validateCoexistence(spec, reports) {
  assert.equal(spec.format, 'harness-coexistence-v1');
  assert.equal(spec.agents.length, 3);
  assert.equal(spec.boot_orders.length, 6);
  assert.equal(new Set(spec.boot_orders.map(JSON.stringify)).size, 6);
  const sorted = values => [...values].sort((a, b) => a.name.localeCompare(b.name));
  for (const language of ['php', 'ts', 'py']) {
    const rows = reports[language];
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
      // Read from the model wire and the tool handlers each language exposes.
      const { native: stepNative, ...step } = row.child_step_revoked ?? {};
      const stepSpec = spec.child_step_revoked, stepWanted = stepSpec.expected;
      const laterCalls = stepSpec.calls.slice(stepSpec.calls.indexOf(stepSpec.revoked) + 1);
      assert.deepEqual({ parked_requests: step.parked_requests, parked_approvals: step.parked_approvals }, { parked_requests: stepWanted.parked_requests, parked_approvals: stepWanted.parked_approvals }, at + ': the child step must first be parked on every one of its approvals');
      const laterRan = laterCalls.filter(name => step.handlers?.[name] !== 0);
      assert.deepEqual(laterRan, [], `${at}: no call after a revoked call in a linked child's step may ever run, on this resume or a later one; ran: ${laterRan.join(', ')} (handlers ${JSON.stringify(step.handlers)}, second resume ran ${step.second_resume_handlers})`);
      assert.equal(step.requests_after_refusal, stepWanted.requests_after_refusal, `${at}: no model request may follow a linked child's refused call, across both resumes; made ${step.requests_after_refusal}`);
      assert.deepEqual(step, stepWanted, `${at}: a linked child's step with a revoked call must run only the calls before it, fail the child (${stepWanted.code}), answer each later call as not run and stay failed on a second resume; got ${JSON.stringify(step)}`);
      assert.equal(typeof stepNative?.first?.class, 'string', at + ': retain the native step refusal');
      for (const id of ['task_only', 'extra_actor']) {
        const { native, ...actual } = row.legacy_child[id];
        const expected = id === 'task_only' ? { refused: false, requests: 1, child_started: true, actor_matches_parent: true } : spec.legacy_child.expected[language];
        assert.deepEqual(actual, expected, at + ': record native legacy extra-actor divergence/' + id);
        assert.equal(typeof native.class, 'string', at + ': retain native legacy result');
      }
    }
  }
  return { languages: 3, bootOrdersPerLanguage: 6, agentsPerOrder: 3, positiveHandlers: 54, hostileRequestsRefused: 162, foreignRegistriesRefused: 54, collisionsRefused: 90, boundActorHandoffs: 54, approvalBoundaries: 18, childAuthorityRefusals: 18, childPolicyCases: 54, legacyExtraActorDivergences: 18, legacyChildPositiveControls: 18, childResumeRevocations: 18, childStepRevocations: 18, skipped: 0 };
}
