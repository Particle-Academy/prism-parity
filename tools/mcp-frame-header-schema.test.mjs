import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '@particle-academy/fancy-schema';
import { checkObservations, mcpFrameHeaderFailures, observeFrame } from './mcp-frame-header/contract.mjs';
import { gates } from './gate-contracts.mjs';
import { requireVerdict } from './alignment-contracts.mjs';

const check = compile(JSON.parse(readFileSync(new URL('../schema/cases.schema.json', import.meta.url), 'utf8')));
const fixture = () => JSON.parse(readFileSync(new URL('../suites/mcp-frame-header/cases.json', import.meta.url), 'utf8'));
const nonce = '0123456789abcdef';
const frame = (header) => `${header}\npreamble\n\nbody\n\n</untrusted-tool-output id="${nonce}">`;

test('frame header gate rejects zero work, drift, missing predictions and failed exits', () => {
  const valid = 'mcp-frame-header ts: 13 executed; 0 changed; independent predictions and check passed.';
  assert.doesNotThrow(() => requireVerdict('mcpFrameHeader', { status: 0, stdout: valid }, gates.mcpFrameHeader));
  for (const stdout of ['', valid.replace('13 executed', '0 executed'), valid.replace('0 changed', '1 changed'), valid.replace('independent predictions and ', '')]) {
    assert.throws(() => requireVerdict('mcpFrameHeader', { status: 0, stdout }, gates.mcpFrameHeader), /missing.*verdict/);
  }
  assert.throws(() => requireVerdict('mcpFrameHeader', { status: 1, stdout: valid }, gates.mcpFrameHeader), /exit/);
});

test('recorded observations satisfy the schema and the independent predictions', () => {
  assert.equal(check(fixture()).valid, true);
  assert.deepEqual(mcpFrameHeaderFailures(fixture()), []);
});

for (const [name, mutate] of [
  ['no cases', (d) => { d.cases = []; }],
  ['missing PHP column', (d) => { delete d.cases[0].result.php; }],
  ['foreign language', (d) => { d.cases[0].result.ruby = null; }],
  ['unknown operation', (d) => { d.cases[0].given.kind = 'body'; }],
  ['a code point beyond Unicode', (d) => { d.cases[0].given.tool = [0x110000]; }],
  ['an empty tool name', (d) => { d.cases[0].given.tool = []; }],
  ['an unbounded name', (d) => { d.cases[0].given.tool = Array(257).fill(97); }],
  ['an extra observation field', (d) => { d.cases[0].result.ts.raw = 'private'; }],
  ['a case without a reason', (d) => { d.cases[0].notes = ''; }],
  ['a malformed identity', (d) => { d.cases[0].id = 'mf-0001'; }],
]) test(`frame header schema refuses ${name}`, () => {
  const document = fixture(); mutate(document); assert.equal(check(document).valid, false);
});

test('a surrogate pair written as two code points is refused, not compared', () => {
  const document = fixture(); document.cases[0].given.tool = [0xD83D, 0xDE00];
  assert.match(mcpFrameHeaderFailures(document).join('\n'), /surrogate pair/);
});
test('a lone surrogate needs ill-formed bytes for PHP, and those bytes must be ill-formed', () => {
  const withoutBytes = fixture(); withoutBytes.cases[0].given.tool = [97, 0xD800];
  assert.match(mcpFrameHeaderFailures(withoutBytes).join('\n'), /PHP needs its own ill-formed bytes/);
  const wellFormed = fixture(); wellFormed.cases[0].given.tool = [97, 0xD800]; wellFormed.cases[0].given.php_tool_hex = '61efbfbd';
  assert.match(mcpFrameHeaderFailures(wellFormed).join('\n'), /well-formed UTF-8/);
  const unneeded = fixture(); unneeded.cases[0].given.php_tool_hex = '61c3';
  assert.match(mcpFrameHeaderFailures(unneeded).join('\n'), /only for a tool that is ill-formed/);
  const odd = fixture(); odd.cases[0].given.php_tool_hex = '61c';
  assert.equal(check(odd).valid, false);
});
test('forged agreement cannot hide native drift', () => {
  const document = fixture(); document.cases[1].result.py = { ...document.cases[1].result.py, closed: false };
  assert.match(mcpFrameHeaderFailures(document).join('\n'), /agreement differs/);
});
test('three implementations agreeing on an unescaped header fail the prediction', () => {
  const document = fixture();
  for (const language of ['php', 'ts', 'py']) document.cases[1].result[language] = { header: '<untrusted-tool-output source="mcp:acme" tool="a"b" id="NONCE">', closed: true };
  assert.match(mcpFrameHeaderFailures(document).join('\n'), /independent prediction failed/);
});

test('the normaliser replaces only the trailing id and requires one closed frame', () => {
  const header = `<untrusted-tool-output source="mcp:a" tool="b" id="${nonce}">`;
  assert.deepEqual(observeFrame(frame(header)), { header: '<untrusted-tool-output source="mcp:a" tool="b" id="NONCE">', closed: true });
  assert.deepEqual(observeFrame(`prefix: ${frame(header)}. suffix`), { header: '<untrusted-tool-output source="mcp:a" tool="b" id="NONCE">', closed: false });
  const forged = `<untrusted-tool-output source="mcp:a" tool="x" id="fedcba9876543210" id="${nonce}">`;
  assert.equal(observeFrame(frame(forged)).header, '<untrusted-tool-output source="mcp:a" tool="x" id="fedcba9876543210" id="NONCE">');
  assert.equal(observeFrame(frame(`<untrusted-tool-output source="mcp:a" tool="a\nb" id="${nonce}">`)).closed, false);
  assert.equal(observeFrame(`${frame(header)}\n</untrusted-tool-output id="${nonce}">`).closed, false);
  assert.deepEqual(observeFrame('no frame at all'), { header: null, closed: false });
});

// A native run is reported row by row: a build that breaks the rule in several
// places must name every affected row, not stop at the first.
test('a native check names every row that differs, not only the first', () => {
  const document = fixture();
  const observed = document.cases.map((entry) => ({ id: entry.id, observed: entry.result.ts }));
  assert.deepEqual(checkObservations(document, 'ts', observed), []);
  const broken = observed.map((row) => ({ ...row, observed: { header: 'changed', closed: true } }));
  const failures = checkObservations(document, 'ts', broken);
  for (const entry of document.cases) {
    assert.ok(failures.some((line) => line.startsWith(`${entry.id}: independent prediction failed`)), `${entry.id} prediction not reported`);
    assert.ok(failures.some((line) => line.startsWith(`${entry.id}: native MCP frame header observation changed`)), `${entry.id} change not reported`);
  }
});
