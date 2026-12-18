// Record the TypeScript port's report for every harness-skill-held case, as a
// run artifact (tools/row-provenance.mjs names the format).
//
// Runs the port's BUILT package (npm run build first) with an in-memory
// session store and a scripted model client; any network use fails the case.
// The parker and the executor are two runtimes over one tool registry; the
// harness is registered with the executor. Decisions are recorded as one
// batch through recordDecisions, with no resume; then the executor resumes
// once with an empty prompt.
//
//   node tools/harness-skill-held/record-ts.mjs <prism-harness-ts checkout> <artifact.json>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [checkout, out] = process.argv.slice(2);
if (!checkout || !out) {
  console.error('Usage: node record-ts.mjs <prism-harness-ts checkout> <artifact.json>');
  process.exit(3);
}
const root = path.resolve(checkout);
const here = path.dirname(fileURLToPath(import.meta.url));
const spec = JSON.parse(fs.readFileSync(path.join(here, 'skill-held-cases.json'), 'utf8'));
const SKILLS = path.join(here, 'skills');

const api = await import(pathToFileURL(path.join(root, 'dist', 'index.js')).href);
const rows = await import(pathToFileURL(path.join(root, 'dist', 'thread-rows.js')).href);
const { AgentRuntime, MemorySessionStore, ModeRegistry, PrismHarness, SkillRegistry, ToolRegistry, recordDecisions } = api;

globalThis.fetch = () => { throw new Error('This recorder makes no network requests.'); };
const code = error => String(error?.code ?? error?.message ?? error);

async function runCase(entry) {
  const ran = { search: 0, booking: 0 };
  const tools = new ToolRegistry();
  for (const name of Object.keys(ran)) tools.register({ name, handle: async () => { ran[name] += 1; return `${name} done`; } });
  const offered = [];
  const queue = [];
  let n = 0;
  for (const step of entry.steps) queue.push({ text: '', finishReason: 'tool_calls', toolCalls: step.map(([name, args]) => ({ id: `c${++n}`, name, arguments: args })) });
  const client = async request => {
    offered.push(request.tools.map(tool => tool.name).includes('booking'));
    return queue.shift() ?? { text: 'Done.', finishReason: 'stop' };
  };
  const runtime = skills => new AgentRuntime({ client, tools, skills: new SkillRegistry(SKILLS),
    modes: new ModeRegistry({ default: 'chat', modes: { chat: { system_prompt: 'Chat.', tools: ['search', 'booking'], requires_approval: ['booking'], skills } } }) });
  // The durable slot holds threads and pending approvals: an in-memory store
  // declared durable, as the port's own tests do; nothing leaves the process.
  class DurableMemory extends MemorySessionStore { durability() { return 'durable'; } }
  const durable = new DurableMemory();
  const ephemeral = new MemorySessionStore();
  const executor = runtime(entry.executor_skills);
  const harness = new PrismHarness({ drivers: { e: () => ephemeral, d: () => durable }, stores: { ephemeral: 'e', durable: 'd' }, runtime: executor });
  const session = () => harness.for({ type: 'User', id: 1 }).session('chat');

  if (entry.host_step) {
    await session().thread().record([{ type: 'user', content: 'q' }, { type: 'assistant', content: '', tool_calls: [{ id: 'hb', name: 'booking', arguments: { query: 'Rome' } }], tool_approval_requests: [{ approval_id: 'apr_hb', tool_call_id: 'hb' }] }]);
  } else {
    await runtime(entry.parker_skills).send(session(), 'go');
  }

  const decisionRefusals = [];
  const resumeRefusals = [];
  const pending = rows.pendingApprovalIds(await session().thread().readerRows());
  if (pending.length > 0) {
    try {
      await recordDecisions(session(), pending.map(approvalId => ({ approvalId, approved: true, reason: null })));
    } catch (error) {
      decisionRefusals.push(code(error));
    }
  }
  try {
    await executor.send(session(), '');
  } catch (error) {
    resumeRefusals.push(code(error));
  }

  const results = (await session().thread().messages()).map(entry => entry.message).filter(message => message.type === 'tool_result')
    .flatMap(message => (Array.isArray(message.tool_results) ? message.tool_results : [])).filter(result => result.tool_name === 'booking').map(result => result.result);
  return {
    offered,
    ran: ran.booking,
    results,
    decision_refusals: decisionRefusals,
    resume_refusals: resumeRefusals,
    pending: rows.pendingApprovalIds(await session().thread().readerRows()).length,
  };
}

const recorded = {};
for (const entry of spec.cases) {
  try {
    recorded[entry.id] = await runCase(entry);
  } catch (error) {
    console.error(`${entry.id}: ${error?.stack ?? error}`);
    process.exit(2);
  }
}

const git = args => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const sha = git(['rev-parse', 'HEAD']);
const dirty = git(['status', '--porcelain', '--untracked-files=no', '--', 'src']);
if (!/^[0-9a-f]{40}$/.test(sha) || dirty !== '') {
  console.error(`The port at ${root} must be a clean, identified commit to record from.`);
  process.exit(3);
}
fs.writeFileSync(out, `${JSON.stringify({ language: 'ts', recorder: 'tools/harness-skill-held/record-ts.mjs', repo: 'particle-academy/prism-harness-ts', sha, rows: recorded }, null, 2)}\n`);
console.error(`Recorded ${Object.keys(recorded).length} ts case(s) from prism-harness-ts ${sha}.`);
