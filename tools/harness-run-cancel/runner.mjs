// G-285 harness-run-cancel, TypeScript runner: one scripted run per row through
// the real AgentRuntime. The model is a scripted client and fetch is refused.
// The cancel comes from a SECOND PrismHarness and runtime built on their own
// FileSessionStore instances over the same temp directory, as another process.
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Corpus } from '../../loaders/ts/src/index.js';
import { REFUSAL } from '../run-cancel-contract.mjs';
import { idForm } from './id-forms.mjs';

globalThis.fetch = () => { throw new Error('The run-cancel corpus never uses the network.'); };

const root = fileURLToPath(new URL('../../', import.meta.url));
const corpus = Corpus.open(root);
const moduleUrl = process.env.PRISM_HARNESS_TS
  ? pathToFileURL(join(process.env.PRISM_HARNESS_TS, 'dist/index.js')).href
  : import.meta.resolve('@particle-academy/prism-harness');
const harness = await import(moduleUrl);
const packageVersion = JSON.parse(readFileSync(new URL('../package.json', moduleUrl), 'utf8')).version;
const { AgentRuntime, PrismHarness, FileSessionStore, ModeRegistry, ToolRegistry, HarnessError, HarnessEvents,
  RunBudget, RunContext, SubagentRunner, recordApproval, recordDecisions } = harness;

const NAMES = { 'run.cancel_requested': 'cancel_requested', 'run.cancelled': 'cancelled', 'run.finished': 'finished', 'run.failed': 'failed' };
const LIFE = { 'run.started': 'started', 'run.resumed': 'resumed' };
const WHO = { same: 'Ada', other: 'Bob', empty: 'Cy' };
const CHILD = 'chat::sub::run_op';
const code = (error) => (error instanceof HarnessError ? error.code : null);
async function drain(stream) { for await (const _ of stream) { /* consume */ } }

/** The modes a row's agent runs under; identical in every runner. */
function modeConfig(spec) {
  if (spec.agent === 'delegating') {
    return {
      chat: { system_prompt: 'You delegate.', tools: ['search', 'run_op'], max_steps: 6, requires_approval: spec.requires_approval,
        subagents: { run_op: { mode: 'op_runner', max_steps: 3 } } },
      op_runner: { system_prompt: 'You run one Op.', tools: ['weather'], requires_approval: ['weather'], max_steps: 4 },
    };
  }

  return { chat: { system_prompt: 'You help.', tools: ['search', 'weather', 'mimic'], max_steps: 6, requires_approval: spec.requires_approval } };
}

const results = [];
for (const entry of corpus.suite('harness-run-cancel').cases('ts')) {
  if (entry.skipped) throw Error('Run-cancel acceptance cannot skip a case');
  const directory = await mkdtemp(join(tmpdir(), 'prism-run-cancel-'));
  try {
    const spec = entry.input;
    const modes = () => new ModeRegistry({ default: 'chat', modes: modeConfig(spec) });
    const events = [];
    const life = [];
    const listener = () => {
      const bus = new HarnessEvents();
      bus.listen((event) => { if (NAMES[event.type]) events.push(event); if (LIFE[event.type]) life.push(LIFE[event.type]); });
      return bus;
    };
    const queue = [];
    let call = 0;
    for (const step of [...spec.before.map((turn) => ({ text: turn.text })), ...spec.script]) {
      call++;
      if (step.calls) {
        queue.push({ text: '', finishReason: 'tool_calls', toolCalls: step.calls.map((name) => ({
          id: `call_g285_${++call}`, name, arguments: name === 'search' ? { query: 'tigers' } : name === 'run_op' ? { task: 'Run the billing Op' }
            : name === 'mimic' ? { q: 'x' } : { city: 'Detroit' } })) });
      } else {
        queue.push({ text: step.text, finishReason: 'stop', structured: { answer: step.text } });
      }
    }
    let requests = 0;
    let onRequest = null;
    let during = null;
    let toolsRun = [];
    const tools = new ToolRegistry()
      .register({ name: 'search', handle: async () => { toolsRun.push('search'); if (during) { const now = during; during = null; await now(); } return 'Found it'; } })
      .register({ name: 'weather', handle: () => { toolsRun.push('weather'); return 'Sunny'; } })
      // A tool whose own result is byte for byte the harness's cancel refusal.
      .register({ name: 'mimic', handle: () => { toolsRun.push('mimic'); return REFUSAL; } });
    const runtime = new AgentRuntime({ modes: modes(), tools, events: listener(), client: async () => {
      requests++;
      if (onRequest) await onRequest(requests);
      const next = queue.shift();
      if (next === undefined) throw new Error('The scripted model has no response left.');
      return next;
    } });
    // Each call builds NEW store instances over the shared directory.
    const make = (own) => new PrismHarness({
      drivers: { eph: () => new FileSessionStore(join(directory, 'ephemeral')), dur: () => new FileSessionStore(join(directory, 'durable')) },
      stores: { ephemeral: 'eph', durable: 'dur' }, runtime: own });
    const workerHarness = make(runtime);
    if (spec.agent === 'delegating') {
      // As the port's own DurableCancel tests wire it: called by a turn, the child runs in that turn's tree.
      const runOp = modes().resolve('chat').subagents.run_op;
      tools.registerFactory('run_op', (session) => new SubagentRunner(workerHarness, runtime)
        .tool(runOp, session, RunContext.root('host', new RunBudget(100)), 'host_run'));
    }
    const worker = (name, scope = 'chat') => workerHarness.for({ type: 'User', id: name }).session(scope);
    const web = (name, scope = 'chat') => make(new AgentRuntime({ modes: modes(), tools: new ToolRegistry(), events: listener(),
      client: async () => { throw new Error('The web process never calls a model.'); } })).for({ type: 'User', id: name }).session(scope);

    let previous = null;
    let otherRun = null;
    for (const turn of spec.before) {
      await runtime.send(worker(WHO[turn.who]), 'setup');
      if (turn.who === 'same') previous = (await web('Ada').run())?.id ?? null;
      if (turn.who === 'other') otherRun = (await web('Bob').run())?.id ?? null;
    }
    events.length = 0;
    toolsRun = [];
    const base = requests;
    const outcomes = [];
    // The G-285 projection starts at the first cancel; earlier events are park vocabulary, kept native.
    let from = null;
    const cancel = async (cancels) => {
      if (cancels.length > 0 && from === null) from = events.length;
      const real = (await web('Ada').run())?.id;
      if (typeof real !== 'string') throw Error('The subject run has no id in the store.');
      for (const one of cancels) outcomes.push(await web(WHO[one.by]).cancel(idForm(one.id, real, previous, otherRun)));
    };
    if (String(spec.cancel_at).startsWith('tool:')) during = () => cancel(spec.cancels);
    else if (String(spec.cancel_at).startsWith('request:')) {
      const at = Number(spec.cancel_at.slice(8)) + base;
      onRequest = async (request) => { if (request === at) { onRequest = null; await cancel(spec.cancels); } };
    } else if (String(spec.cancel_at).startsWith('forge:request:')) {
      // R6: host code (the model client) throws the harness's own refusal. Nobody cancelled.
      const at = Number(spec.cancel_at.slice(14)) + base;
      onRequest = async (request) => { if (request === at) { onRequest = null; throw HarnessError.runCancelled(); } };
    }

    let failure = null;
    let pending = null;
    try {
      const response = await runtime.send(worker('Ada'), 'go');
      pending = response.pendingApprovals?.[0]?.id ?? null;
    } catch (error) {
      if (!(error instanceof HarnessError)) throw error;
      failure = error;
    }
    // G-285 v2: a decision recorded that nothing acts on (this port's decide() records only).
    if (spec.decide_first === 'approve') await runtime.decide(worker('Ada'), pending, true);
    const approvalBefore = pending === null ? null : await web('Ada').approvalStatus(pending);
    if (spec.host_rows) {
      const subject = (await web('Ada').run()).id;
      await web('Bob').thread().record([{ type: 'user', content: `cancel ${subject}` }], subject);
      await web('Ada').thread().record([{ type: 'user', content: 'cancel' }], subject);
    }
    if (spec.cancel_at === 'parked' || spec.cancel_at === 'after') await cancel(spec.cancels);
    await cancel(spec.after);

    let decideRefused = null, resumeRefused = null, decisions = null, resumes = null;
    if (spec.settle) {
      const attempt = async (fn) => { try { await fn(); return null; } catch (error) { return code(error) ?? String(error?.name ?? error); } };
      decisions = {
        recordApproval: await attempt(() => recordApproval(worker('Ada'), pending, true)),
        recordDenial: await attempt(() => recordApproval(worker('Ada'), pending, false)),
        recordDecisions: await attempt(() => recordDecisions(worker('Ada'), [{ approvalId: pending, approved: true }])),
        decide: await attempt(() => runtime.decide(worker('Ada'), pending, true)),
        streamDecision: await attempt(() => drain(runtime.streamDecision(worker('Ada'), [{ approvalId: pending, approved: true }]))),
      };
      resumes = {
        send: await attempt(() => runtime.send(worker('Ada'), '')),
        streamSteps: await attempt(() => drain(runtime.streamSteps(worker('Ada'), ''))),
      };
      decideRefused = Object.values(decisions).every((value) => value === 'approval_not_pending');
      resumeRefused = Object.values(resumes).every((value) => value === 'run_cancelled');
    }

    const view = web('Ada');
    const run = await view.run();
    const subjectId = run?.id ?? null;
    const stored = (await view.state()).run ?? {};
    const parked = spec.cancel_at === 'parked';
    // Only the subject run's events: a subagent child's own events are its tree's, not this run's.
    const own = events.filter((event) => event.runId === subjectId);
    const projected = events.slice(from ?? 0).filter((event) => event.runId === subjectId);
    const final = spec.script.filter((step) => step.text).map((step) => step.text).pop() ?? null;
    const rows = (await view.thread().messages()).map((row) => row.message);
    const refused = [];
    let answerKept = false;
    const names = new Map(rows.filter((row) => row.type === 'assistant').flatMap((row) => (row.tool_calls ?? []).map((c) => [c.id, c.name])));
    for (const row of rows) {
      if (row.type === 'tool_result') for (const result of row.tool_results ?? []) if (result.result === REFUSAL) refused.push(names.get(result.tool_call_id) ?? result.tool_name ?? null);
      if (row.type === 'assistant' && final !== null && row.content === final) answerKept = true;
    }
    const cancelEvents = own.filter((event) => event.type === 'run.cancel_requested' || event.type === 'run.cancelled');
    const key = view.key();
    const tagged = cancelEvents.length === 0 ? null : cancelEvents.every((event) => event.runId === subjectId
      && event.rootRunId === event.runId && (event.parentRunId ?? null) === null && event.sessionKey === key);
    const result = {
      outcomes,
      run_status: run?.status ?? null,
      // Why a run ended, as far as cancel is concerned: 'cancelled', none, or another reason (its words are native).
      failure: run?.failure == null ? null : run.failure === 'cancelled' ? 'cancelled' : 'other',
      // A parked run's stored record is park vocabulary, not cancel: compared natively.
      stored_status: parked ? null : stored.status ?? null,
      ended_as: stored.ended_as ?? null,
      error_code: code(failure),
      model_calls: requests - base,
      tools_run: toolsRun,
      refused_tools: refused,
      final_answer_in_thread: answerKept,
      events: projected.map((event) => NAMES[event.type]),
      request_states: projected.filter((event) => event.type === 'run.cancel_requested').map((event) => event.state),
      events_tagged: tagged,
      approval_status_before: approvalBefore,
      approval_status_after: pending === null ? null : await view.approvalStatus(pending),
      decide_refused: decideRefused,
      resume_refused: resumeRefused,
      flag_set: subjectId === null ? false : await view.cancelRequestedFor(subjectId),
      follow_up: null,
    };
    const native = {
      event_names: own.map((event) => event.type),
      projected_from: own.length - projected.length,
      park_stored_status: parked ? stored.status ?? null : null,
      error: failure === null ? null : failure.constructor.name,
      decisions, resumes,
      run_id_shape: typeof subjectId === 'string' ? subjectId.replace(/[0-9a-f]/g, 'x') : null,
      package_version: packageVersion,
    };

    if (spec.then !== null) {
      const scope = spec.then.scope === 'child' ? CHILD : 'chat';
      const look = () => web('Ada', scope);
      const before = (await look().run())?.id ?? null;
      const rowsBefore = (await look().thread().messages()).length;
      events.length = 0;
      life.length = 0;
      toolsRun = [];
      const callsBefore = requests;
      let error = null;
      try { await runtime.send(worker('Ada', scope), spec.then.prompt); } catch (caught) { error = code(caught) ?? 'unexpected'; }
      const after = await look().run();
      const followed = events.map((event) => NAMES[event.type]);
      result.follow_up = {
        error,
        began_run: (after?.id ?? null) !== before,
        run_status: after?.status ?? null,
        failure: after?.failure ?? null,
        rows_written: (await look().thread().messages()).length - rowsBefore,
        events: followed,
        events_own: events.length === 0 ? null : events.every((event) => event.runId === after?.id),
        model_calls: requests - callsBefore,
        tools_run: toolsRun,
        lifecycle: [...life],
        next: null,
      };
      if (spec.then.next !== null) {
        queue.length = 0;
        queue.push({ text: spec.then.next, finishReason: 'stop', structured: { answer: spec.then.next } });
        events.length = 0;
        const nextCalls = requests;
        let nextError = null;
        try { await runtime.send(worker('Ada', scope), 'A new instruction.'); } catch (caught) { nextError = code(caught) ?? 'unexpected'; }
        result.follow_up.next = { error: nextError, run_status: (await look().run())?.status ?? null,
          events: events.map((event) => NAMES[event.type]), model_calls: requests - nextCalls };
      }
    }
    results.push({ id: entry.id, result, native });
  } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('prism-run-cancel-')) throw Error('Refusing unexpected cleanup path');
    await rm(directory, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ language: 'ts', corpus_version: corpus.version, results }));
