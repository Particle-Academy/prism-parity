#!/usr/bin/env node
// Run one language's native frame header observer and check it against the
// independent predictions and the recorded column. `--record` writes that
// language's column; it never changes inputs or predictions.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { compile } from '@particle-academy/fancy-schema';
import { checkObservations, mcpFrameHeaderFailures, observeFrame } from './mcp-frame-header/contract.mjs';
import { observe } from './mcp-frame-header/ts.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const casesPath = join(root, 'suites/mcp-frame-header/cases.json');
const [language, action] = process.argv.slice(2);
assert(['php', 'ts', 'py'].includes(language) && ['--check', '--record'].includes(action) && process.argv.length === 4,
  'Usage: node tools/mcp-frame-header.mjs php|ts|py --check|--record');
const document = JSON.parse(readFileSync(casesPath, 'utf8'));
const check = compile(JSON.parse(readFileSync(join(root, 'schema/cases.schema.json'), 'utf8')));
assert(check(document).valid, 'MCP frame header input schema rejected; no SDK was loaded');
if (action === '--check') assert.deepEqual(mcpFrameHeaderFailures(document), [], 'MCP frame header evidence contract rejected');

let raw;
if (language === 'ts') raw = await observe(document, process.env.PRISM_MCP_TS_DIST ?? resolve(root, '../prism-mcp-ts/dist/index.js'));
else {
  const bin = language === 'php' ? process.env.PRISM_MCP_PHP_BINARY ?? 'php' : process.env.PRISM_MCP_PY_BINARY ?? 'python';
  const nativeArgs = [...(language === 'php' ? ['-d', 'display_errors=stderr'] : []), join(root, 'tools/mcp-frame-header', language === 'php' ? 'php.php' : 'py.py')];
  const result = spawnSync(bin, nativeArgs,
    { input: JSON.stringify(document), encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.stderr) process.stderr.write(result.stderr);
  assert.equal(result.status, 0, 'Native MCP frame header observer did not complete');
  raw = JSON.parse(result.stdout);
}
assert.equal(raw.length, document.cases.length, 'Native MCP frame header coverage changed');
const rows = raw.map((row, index) => {
  assert.equal(row.id, document.cases[index].id, 'Native MCP frame header row identity changed');
  assert.equal(row.isError, document.cases[index].given.isError, `${row.id}: error flag changed on the way through`);
  return { id: row.id, observed: observeFrame(row.text) };
});

if (action === '--record') {
  for (const [index, row] of rows.entries()) {
    const entry = document.cases[index];
    entry.result[language] = row.observed;
    const values = ['php', 'ts', 'py'].map((name) => entry.result[name]);
    entry.agrees = values.every((value) => value !== null) && values.every((value) => isDeepStrictEqual(value, values[0]));
  }
  writeFileSync(casesPath, JSON.stringify(document, null, 2).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n');
  console.log(`mcp-frame-header ${language}: ${rows.length} recorded.`);
} else {
  const failures = checkObservations(document, language, rows);
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    console.error(`mcp-frame-header ${language}: ${new Set(failures.map((line) => line.split(':')[0])).size} of ${rows.length} rows differ.`);
    process.exit(1);
  }
  console.log(`mcp-frame-header ${language}: ${rows.length} executed; 0 changed; independent predictions and check passed.`);
}
