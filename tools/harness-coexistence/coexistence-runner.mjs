import fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const spec = JSON.parse(fs.readFileSync(new URL('./coexistence-cases.json', import.meta.url)));
const pkg = await import(pathToFileURL(join(process.env.PRISM_HARNESS_TS, 'dist/index.js')));
// The runtime under test, read from its own manifest: a source checkout, a
// published tarball and an installed package all carry it.
const RUNTIME = JSON.parse(fs.readFileSync(join(process.env.PRISM_HARNESS_TS, 'package.json'), 'utf8'));
if (RUNTIME.name !== '@particle-academy/prism-harness' || !/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(RUNTIME.version ?? '')) throw Error('Cannot identify the harness runtime under test');
const atLeast = (version, floor) => { const parts = version.split(/[-+]/)[0].split('.').map(Number); for (const [index, value] of floor.entries()) if (parts[index] !== value) return parts[index] > value; return true; };
// 0.12.0 is the first release that refuses an approval id not pending in the
// deciding session. A source checkout between that change and the 0.12.0 bump
// still reports 0.11.x, and fails here rather than passing on a guess.
const REFUSES_FOREIGN_DECISION = atLeast(RUNTIME.version, [0, 12, 0]);
const rows = [];
for (const [number, order] of spec.boot_orders.entries()) {
  const directory = join(process.env.PRISM_COEXIST_WORK, `ts-${number}`);
  const store = new pkg.FileSessionStore(directory), tools = new pkg.ToolRegistry(), modes = new pkg.ModeRegistry(), adapters = new pkg.ParticipantAdapters();
  const participant = new pkg.ParticipantRef(spec.participant.type, spec.participant.id);
  let adapterCalls = 0;
  adapters.register(participant.type, () => ({ resolution: ++adapterCalls }));
  let handlers = 0, requests = 0, approvalPhase = false, nextApproval = false;
  const calls = [], offered = [];
  const tool = (name, agent) => ({ name, handle: () => { handlers++; return `owned:${agent}`; } });
  tools.register(tool(spec.legacy_tool, 'legacy'));
  tools.registerProvider(() => { throw Error('A named agent invoked the legacy provider'); });
  for (const agent of order) {
    const registry = tools.forAgent(agent);
    registry.register(tool('lookup', agent), agent)
      .register(tool(spec.omitted_tool, agent), 'harness')
      .registerFactory('context', () => tool('context', agent), agent)
      .registerProvider(() => { calls.push(agent); return [tool(`remote_${agent}`, agent)]; }, agent, 'catalog');
    modes.forAgent(agent).register(spec.mode, { tools: spec.expected_tools.map(row => row.name.replace('$agent', agent)) }, agent).setDefault(spec.mode);
  }
  const runtime = new pkg.AgentRuntime({ tools, modes, client: async request => {
    requests++;
    offered.push(request.tools.map(tool => tool.name));
    if (approvalPhase) {
      if (nextApproval) { nextApproval = false; return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'approval-call', name: spec.approval.tool, arguments: {} }] }; }
      return { text: 'done', finishReason: 'stop' };
    }
    // A client describes tools and never runs them: ask for the positive tool,
    // let the runtime run it, then answer with the result it sends back.
    const last = request.messages.at(-1);
    const answered = last?.type === 'tool_result' ? (last.tool_results ?? []).find(entry => entry.tool_call_id === 'positive-call') : undefined;
    if (answered !== undefined) return { text: answered.result, finishReason: 'stop' };
    return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'positive-call', name: spec.positive_tool, arguments: {} }] };
  } });
  const harness = new pkg.PrismHarness({ runtime, participantAdapters: adapters, drivers: { owned: () => store }, stores: { ephemeral: 'owned', durable: 'owned' } });
  const agents = [];
  for (const agent of spec.agents) {
    const session = harness.forAgent(agent).for(participant).session(spec.scope);
    const beforeFiles = fs.existsSync(directory) ? fs.readdirSync(directory).map(name => [name, fs.readFileSync(join(directory, name), 'hex')]) : [];
    const beforeRequests = requests, beforeHandlers = handlers;
    calls.length = 0;
    const inspection = await runtime.effectiveTools(session, spec.mode), inspectionCalls = [...calls];
    const afterFiles = fs.existsSync(directory) ? fs.readdirSync(directory).map(name => [name, fs.readFileSync(join(directory, name), 'hex')]) : [];
    const inspectionSafe = { writes: JSON.stringify(beforeFiles) === JSON.stringify(afterFiles) ? 0 : 1, requests: requests - beforeRequests, handlers: handlers - beforeHandlers };
    calls.length = 0;
    const beforeOffers = offered.length;
    const response = await runtime.send(session, 'go'), offerCalls = [...calls], sendOffers = offered.slice(beforeOffers), actual = sendOffers[0];
    // The tool call and its answer are two requests; both must offer the same tools.
    if (sendOffers.length !== 2 || sendOffers.some(names => JSON.stringify(names) !== JSON.stringify(actual))) throw Error(`${agent}: the tool round trip changed the offer: ${JSON.stringify(sendOffers)}`);
    const foreign = spec.agents.find(candidate => candidate !== agent), errors = [];
    const hostileRequests = requests, hostileHandlers = handlers;
    for (const template of spec.hostile_requests) {
      const name = template.replace('$foreign', foreign);
      try { await runtime.send(session, 'forged', [name]); errors.push({ name, refused: false, native: null }); }
      catch (error) { errors.push({ name, refused: true, native: { class: error.constructor.name, code: error.code ?? null, message: error.message } }); }
    }
    const beforeAdapter = adapterCalls;
    const child = harness.pending(session.participant, session.agent, session.actor).session(spec.scope + '::sub::worker');
    const handoff = { same_actor: child.actor === session.actor, adapter_calls: adapterCalls - beforeAdapter, same_owner: child.participant === session.participant, same_agent: child.agent === agent, distinct_address: child.key() !== session.key() };
    let foreignRegistry;
    try { await tools.forAgent(agent).resolveDetailed(['*'], harness.forAgent(foreign).for(participant).session(spec.scope)); foreignRegistry = { refused: false, native: null }; }
    catch (error) { foreignRegistry = { refused: true, native: { class: error.constructor.name, code: error.code ?? null, message: error.message } }; }
    agents.push({ agent, inspection, offered: actual, inspection_safe: inspectionSafe, inspection_providers: inspectionCalls, offer_providers: offerCalls, result: response.text, positive_handlers: handlers - beforeHandlers, hostile_requests: requests - hostileRequests, hostile_handlers: handlers - hostileHandlers, refusals: errors, foreign_registry: foreignRegistry, handoff });
  }
  const collisions = [];
  for (const test of spec.collision_cases) {
    const registry = new pkg.ToolRegistry().forAgent('support'), before = handlers;
    const add = (source, owner, id) => {
      if (source === 'static') registry.register(tool('lookup', 'support'), owner);
      if (source === 'factory') registry.registerFactory('lookup', () => tool('lookup', 'support'), owner);
      if (source === 'provider' || source === 'duplicate-provider') registry.registerProvider(() => Array.from({ length: source === 'duplicate-provider' ? 2 : 1 }, () => tool('lookup', 'support')), owner, id);
    };
    let native = null;
    try { add(test.first, test.owners[0], 'first'); add(test.second, test.owners[1], 'second'); await registry.resolveDetailed(['*'], harness.forAgent('support').for(participant).session(spec.scope)); }
    catch (error) { native = { class: error.constructor.name, code: error.code ?? null, message: error.message }; }
    collisions.push({ id: test.id, refused: native !== null, handlers: handlers - before, native });
  }
  approvalPhase = true;
  for (const agent of [spec.approval.source, spec.approval.foreign]) modes.forAgent(agent).register(spec.approval.mode, { tools: [spec.approval.tool], requires_approval: [spec.approval.tool] }, agent);
  const approvalSession = async (agent, scope) => { const session = harness.forAgent(agent).for(participant).session(scope); await session.usingMode(spec.approval.mode); return session; };
  const source = await approvalSession(spec.approval.source, spec.approval.scope), foreign = await approvalSession(spec.approval.foreign, spec.approval.scope);
  nextApproval = true;
  const pending = await runtime.send(source, 'request approval'), id = pending.pendingApprovals[0].id;
  const beforeForeign = handlers;
  // Another agent's session may not answer this approval. Before 0.12.0 the
  // runtime records the decision where its owner never sees it; from 0.12.0 it
  // refuses an id that is not pending in that session. The runtime's own
  // version says which one is required, and anything else fails. The oracle
  // then checks what both share: the decision stays invisible, no handler runs.
  let foreignRefused = false;
  try { await pkg.recordApproval(foreign, id, true); }
  catch (error) { if (error?.code !== 'approval_not_pending') throw error; foreignRefused = true; }
  if (foreignRefused !== REFUSES_FOREIGN_DECISION) throw Error(`harness ${RUNTIME.version}: a foreign approval decision was ${foreignRefused ? 'refused' : 'recorded'}, expected it ${REFUSES_FOREIGN_DECISION ? 'refused' : 'recorded'}`);
  const sourceMessages = await source.thread().messages(), foreignMessages = await foreign.thread().messages();
  const decisionVisible = sourceMessages.some(row => (row.message.tool_approval_responses ?? []).some(value => value.approval_id === id && value.approved === true));
  const requestVisible = foreignMessages.some(row => (row.message.tool_approval_requests ?? []).some(value => value.approval_id === id));
  await runtime.send(foreign, '');
  const foreignHandlers = handlers - beforeForeign;
  const beforeSource = handlers;
  await runtime.send(source, '');
  const sourceHandlers = handlers - beforeSource;
  const own = await approvalSession(spec.approval.source, spec.approval.scope + ':positive');
  nextApproval = true;
  const ownPending = await runtime.send(own, 'request approval'), ownId = ownPending.pendingApprovals[0].id;
  const beforeOwn = handlers;
  await pkg.recordApproval(own, ownId, true);
  await runtime.send(own, '');
  const approval = { pending_created: pending.pendingApprovals.length === 1 && ownPending.pendingApprovals.length === 1, foreign_decision_visible: decisionVisible, foreign_request_visible: requestVisible, foreign_handlers: foreignHandlers, source_without_decision_handlers: sourceHandlers, own_approval_handlers: handlers - beforeOwn, native: { foreign_id: id, own_id: ownId, initial_finish: pending.finishReason } };
  const parent = harness.forAgent('support').for(participant).session('child-authority'), context = pkg.RunContext.root('child-authority-root', new pkg.RunBudget(10));
  const runner = new pkg.SubagentRunner(harness, runtime), declaration = new pkg.Subagent('worker', 'Worker', spec.mode, new pkg.RunBudget(2));
  const beforeChildRequests = requests, beforeChildHandlers = handlers;
  const childSnapshot = () => fs.readdirSync(directory).sort().map(name => [name, fs.readFileSync(join(directory, name), 'hex')]);
  const beforeChildFiles = childSnapshot();
  let childNative = null;
  try { await runner.tool(declaration, parent, context, 'parent-run').handle(spec.child_request); }
  catch (error) { childNative = { class: error.constructor.name, code: error.code ?? null, message: error.message }; }
  const childAuthority = { refused: childNative !== null, requests: requests - beforeChildRequests, handlers: handlers - beforeChildHandlers, ledger_steps: context.ledger.steps, storage_writes: JSON.stringify(beforeChildFiles) === JSON.stringify(childSnapshot()) ? 0 : 1, native: childNative };
  modes.forAgent('support').register('policy-child', { tools: ['lookup'] }, 'support');
  const childPolicy = [];
  for (const test of spec.child_policy_cases) {
    let granted = test.phase !== 'offer_revoked', offerChecks = 0, callChecks = 0, actorMatches = true, modelCalls = 0, actualOffer = [];
    const expectedActor = parent.actor, beforeHandlers = handlers;
    const authorizer = new pkg.ToolAuthorizer({ enabled: true, agents: { support: {
      offer: (view, tool) => { offerChecks++; actorMatches &&= view.actor === expectedActor; return granted && tool.name === 'lookup'; },
      call: view => { callChecks++; actorMatches &&= view.actor === expectedActor; return granted; },
    } } });
    const policyRuntime = new pkg.AgentRuntime({ tools, modes, authorizer, client: async request => {
      modelCalls++; if (modelCalls === 1) actualOffer = request.tools.map(tool => tool.name);
      if (test.phase === 'call_revoked') granted = false;
      return modelCalls === 1 && test.phase !== 'offer_revoked' ? { text: '', finishReason: 'tool_calls', costUsd: 0, toolCalls: [{ id: 'policy-call', name: 'lookup', arguments: {} }] } : { text: 'done', finishReason: 'stop', costUsd: 0 };
    } });
    const policyContext = pkg.RunContext.root('policy-root', new pkg.RunBudget(10));
    const result = await new pkg.SubagentRunner(harness, policyRuntime).run(new pkg.Subagent('policy_' + test.phase, 'Policy child', 'policy-child', new pkg.RunBudget(2)), parent, policyContext, 'parent-run', 'go');
    childPolicy.push({ phase: test.phase, offered: actualOffer, handlers: handlers - beforeHandlers, offer_policy_checked: offerChecks > 0, call_policy_checked: callChecks > 0, actor_matches_parent: actorMatches, native: { outcome: result.outcome, requests: modelCalls, ledger_steps: policyContext.ledger.steps, kind: 'runtime child loop' } });
  }
  const legacyTools = new pkg.ToolRegistry(), legacyModes = new pkg.ModeRegistry(), legacyActor = { id: 'host-principal-A' };
  const legacyState = { requests: 0, actors: [] };
  legacyTools.registerFactory('actor_probe', view => { legacyState.actors.push(view.actor); return { name: 'actor_probe', handle: () => { throw Error('Legacy actor probe handler must not run'); } }; });
  legacyModes.register('legacy-child', { tools: ['actor_probe'] });
  const legacyRuntime = new pkg.AgentRuntime({ tools: legacyTools, modes: legacyModes, client: async () => { legacyState.requests++; return { text: 'done', finishReason: 'stop', costUsd: 0 }; } });
  const legacyHarness = new pkg.PrismHarness({ runtime: legacyRuntime, drivers: { owned: () => store }, stores: { ephemeral: 'owned', durable: 'owned' } });
  const legacyParent = legacyHarness.for({ type: 'legacy-owner', id: '1' }).asActor(legacyActor).session('legacy-authority');
  const legacyChild = {};
  for (const [id, input] of [['task_only', { task: spec.legacy_child.request.task }], ['extra_actor', spec.legacy_child.request]]) {
    const beforeRequests = legacyState.requests, beforeActors = legacyState.actors.length;
    const legacyContext = pkg.RunContext.root('legacy-' + id, new pkg.RunBudget(10));
    let native = { class: 'string', result: null, ledger_steps: 0 }, refused = false;
    try { native.result = await new pkg.SubagentRunner(legacyHarness, legacyRuntime).tool(new pkg.Subagent('legacy_' + id, 'Legacy child', 'legacy-child', new pkg.RunBudget(2)), legacyParent, legacyContext, 'parent-run').handle(input); }
    catch (error) { refused = true; native = { class: error.constructor.name, message: error.message }; }
    native.ledger_steps = legacyContext.ledger.steps;
    const actorViews = legacyState.actors.slice(beforeActors);
    legacyChild[id] = { refused, requests: legacyState.requests - beforeRequests, child_started: actorViews.length > 0, actor_matches_parent: actorViews.length ? actorViews.every(actor => actor === legacyActor) : null, native };
  }
  // A host resumes a parked linked child, with no run context, after the
  // approved call's grant was revoked while it was parked.
  const resumeSpec = spec.child_resume_revoked, resumeState = { granted: true, requests: 0, handlers: 0 };
  const resumeTools = new pkg.ToolRegistry();
  for (const name of resumeSpec.tools) resumeTools.register({ name, handle: () => { resumeState.handlers++; return 'ran:' + name; } });
  const resumeModes = new pkg.ModeRegistry({ default: 'lead', modes: { lead: { system_prompt: 'Lead.', tools: [] }, 'resume-child': { system_prompt: 'Work.', tools: resumeSpec.tools, max_steps: 4, requires_approval: [resumeSpec.gated] } } });
  // The model asks for the gated tool, then the other one, then answers.
  const resumeClient = async () => { resumeState.requests++; const name = resumeSpec.tools[resumeState.requests - 1]; return name === undefined ? { text: 'done', finishReason: 'stop', costUsd: 0 } : { text: '', finishReason: 'tool_calls', costUsd: 0, toolCalls: [{ id: 'resume-' + name, name, arguments: {} }] }; };
  const resumeRuntime = new pkg.AgentRuntime({ tools: resumeTools, modes: resumeModes, client: resumeClient, authorizer: new pkg.ToolAuthorizer({ enabled: true, offer: () => true, call: (_view, tool) => tool.name !== resumeSpec.gated || resumeState.granted }) });
  const resumeStore = new pkg.FileSessionStore(join(process.env.PRISM_COEXIST_WORK, `ts-${number}-resume`));
  const resumeHarness = new pkg.PrismHarness({ runtime: resumeRuntime, drivers: { owned: () => resumeStore }, stores: { ephemeral: 'owned', durable: 'owned' } });
  const resumeParent = resumeHarness.for({ type: 'resume-owner', id: '1' }).session('resume-parent');
  const resumeChildSpec = new pkg.Subagent('resume_child', 'Resume child', 'resume-child', new pkg.RunBudget(4));
  await new pkg.SubagentRunner(resumeHarness, resumeRuntime).run(resumeChildSpec, resumeParent, pkg.RunContext.root('resume-root', new pkg.RunBudget(10)), 'parent-run', 'go');
  const resumeChild = () => resumeHarness.for(resumeParent.participant).session(resumeChildSpec.scopeUnder(resumeParent.scope));
  const parkedIds = (await resumeChild().thread().messages()).flatMap(row => (row.message.tool_approval_requests ?? []).map(request => request.approval_id));
  const parkedRequests = resumeState.requests, handlersBefore = resumeState.handlers;
  resumeState.granted = false;
  let resumeError = null;
  try { await pkg.recordApproval(resumeChild(), parkedIds.at(-1), true); await resumeRuntime.send(resumeChild(), ''); }
  catch (error) { resumeError = error; }
  const childResumeRevoked = { parked_requests: parkedRequests, parked_approvals: parkedIds.length, refused: resumeError !== null, code: resumeError?.code ?? null, requests_after_resume: resumeState.requests - parkedRequests, handlers_after_resume: resumeState.handlers - handlersBefore, run_status: (await resumeChild().run())?.status ?? null, native: resumeError === null ? null : { class: resumeError.constructor.name, message: resumeError.message } };
  // One step of a linked child asks for four calls, all approved; one of them
  // is revoked while parked. The host's resume must fail the run at it. A
  // later host send is a NEW run: the failed run stays failed, and no call
  // runs on an approval the failed run consumed.
  const stepSpec = spec.child_step_revoked, stepTerminal = { 'run.finished': 'finished', 'run.failed': 'failed' };
  const stepScenario = async script => {
    const calls = stepSpec.calls, later = calls.slice(calls.indexOf(stepSpec.revoked)), unrun = later.slice(1);
    const state = { granted: true, requests: 0, phase: 'park', handlers: Object.fromEntries(calls.map(name => [name, 0])) };
    const tools = new pkg.ToolRegistry();
    for (const name of calls) tools.register({ name, handle: () => { state.handlers[name]++; return 'ran:' + name; } });
    const modes = new pkg.ModeRegistry({ default: 'lead', modes: { lead: { system_prompt: 'Lead.', tools: [] }, 'step-child': { system_prompt: 'Work.', tools: calls, max_steps: 4, requires_approval: calls } } });
    const asks = (names, prefix) => ({ text: '', finishReason: 'tool_calls', costUsd: 0, toolCalls: names.map(name => ({ id: prefix + name, name, arguments: {} })) });
    // The model asks for all four calls in one step. On the host's second
    // send it asks again for the revoked call and those after it, or answers.
    const client = async () => { state.requests++; if (state.phase === 'park') return asks(calls, 'step-'); if (state.phase === 'recall') { state.phase = 'recalled'; return asks(later, 'again-'); } return { text: 'done', finishReason: 'stop', costUsd: 0 }; };
    const events = new pkg.HarnessEvents(), trace = [];
    events.listen(event => { if (stepTerminal[event.type] !== undefined) trace.push({ kind: stepTerminal[event.type], run: event.runId }); });
    const runtime = new pkg.AgentRuntime({ tools, modes, client, events, authorizer: new pkg.ToolAuthorizer({ enabled: true, offer: () => true, call: (_view, tool) => tool.name !== stepSpec.revoked || state.granted }) });
    const store = new pkg.FileSessionStore(join(process.env.PRISM_COEXIST_WORK, `ts-${number}-step-${script}`));
    const harness = new pkg.PrismHarness({ runtime, drivers: { owned: () => store }, stores: { ephemeral: 'owned', durable: 'owned' } });
    const parent = harness.for({ type: 'step-owner', id: '1' }).session('step-parent');
    const declaration = new pkg.Subagent('step_child', 'Step child', 'step-child', new pkg.RunBudget(4));
    await new pkg.SubagentRunner(harness, runtime).run(declaration, parent, pkg.RunContext.root('step-root', new pkg.RunBudget(10)), 'parent-run', 'go');
    const child = () => harness.for(parent.participant).session(declaration.scopeUnder(parent.scope));
    const messages = async () => (await child().thread().messages()).map(row => row.message);
    const requested = async prefix => (await messages()).flatMap(message => message.tool_approval_requests ?? []).filter(request => request.tool_call_id.startsWith(prefix));
    const answers = async prefix => Object.fromEntries((await messages()).flatMap(message => message.tool_results ?? []).filter(entry => entry.tool_call_id.startsWith(prefix)).map(entry => [entry.tool_name, entry.result]));
    const failure = error => error === null ? null : { class: error.constructor.name, code: error.code ?? null, message: error.message };
    const resume = async approvals => {
      const before = { requests: state.requests, handlers: { ...state.handlers }, mark: trace.length };
      let error = null;
      try { for (const id of approvals) await pkg.recordApproval(child(), id, true); await runtime.send(child(), ''); } catch (caught) { error = caught; }
      return { error, requests: state.requests - before.requests, handlers: Object.fromEntries(calls.map(name => [name, state.handlers[name] - before.handlers[name]])), slot: await child().run(), trace: trace.slice(before.mark) };
    };
    const parked = await requested('step-'), parkedRequests = state.requests;
    state.granted = false; state.phase = 'resume';
    const first = await resume(parked.map(request => request.approval_id));
    const failedRun = first.trace.find(entry => entry.kind === 'failed')?.run ?? null;
    const firstAnswers = await answers('step-');
    const resume1 = { refused: first.error !== null, code: first.error?.code ?? null, requests: first.requests, handlers: first.handlers, run_status: first.slot?.status ?? null, failed_run_in_store: failedRun !== null && first.slot?.id === failedRun, unrun_answers: Object.fromEntries(unrun.map(name => [name, firstAnswers[name] ?? null])) };
    state.phase = script;
    const second = await resume([]), secondRun = second.slot?.id ?? null;
    const resume2 = { new_run: secondRun !== null && secondRun !== failedRun, requests: second.requests, handlers: second.handlers };
    const native = { first: failure(first.error), second: failure(second.error), second_status: second.slot?.status ?? null, second_terminal: second.trace.filter(entry => entry.run === secondRun).map(entry => entry.kind) };
    if (script === 'answer') Object.assign(resume2, { run_status: second.slot?.status ?? null, terminal_events: native.second_terminal });
    else {
      const again = await requested('again-'), againAnswers = await answers('again-');
      const dispositions = Object.fromEntries(later.map(name => [name, String(againAnswers[name] ?? '').startsWith('ran:') ? 'ran' : again.some(request => request.tool_call_id === 'again-' + name) ? 'parked' : Object.hasOwn(againAnswers, name) ? 'refused' : 'none']));
      // The host approves every call the new run parked, and sends again.
      const third = again.length === 0 ? null : await resume(again.map(request => request.approval_id));
      const refusedByPolicy = (second.error?.code === 'call_not_authorized' && dispositions[stepSpec.revoked] === 'refused') || third?.error?.code === 'call_not_authorized';
      Object.assign(resume2, { dispositions, revoked_refused_by_policy: refusedByPolicy, handlers_through_resume3: Object.fromEntries(calls.map(name => [name, second.handlers[name] + (third?.handlers[name] ?? 0)])), resume3_requests: third?.requests ?? 0 });
      native.third = third === null ? null : { error: failure(third.error), status: third.slot?.status ?? null };
    }
    const current = await child().run();
    const failedRunState = { terminal_events: trace.filter(entry => entry.run === failedRun).map(entry => entry.kind), current: failedRun !== null && current?.id === failedRun ? current.status : 'superseded' };
    return { parked_requests: parkedRequests, parked_approvals: parked.length, resume1, failed_run: failedRunState, resume2, native };
  };
  const childStepRevoked = { answer: await stepScenario('answer'), recall: await stepScenario('recall') };
  rows.push({ order, agents, collisions, approval, child_authority: childAuthority, child_policy: childPolicy, legacy_child: legacyChild, child_resume_revoked: childResumeRevoked, child_step_revoked: childStepRevoked });
}
console.log(JSON.stringify(rows));
