#!/usr/bin/env node
// Run one language's native parameter header observer and check it against
// the predictions and the recorded column. `--record` writes that language's
// column; it never changes inputs or predictions.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { compile } from '@particle-academy/fancy-schema';
import { expectedFor, languages, mcpParamHeaderFailures, observeOutcome } from './mcp-param-header/contract.mjs';
import { observe } from './mcp-param-header/ts.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const casesPath = join(root, 'suites/mcp-param-header/cases.json');
const [language, action] = process.argv.slice(2);
assert(languages.includes(language) && ['--check', '--record'].includes(action) && process.argv.length === 4,
  'Usage: node tools/mcp-param-header.mjs php|ts|py --check|--record');
const document = JSON.parse(readFileSync(casesPath, 'utf8'));
const check = compile(JSON.parse(readFileSync(join(root, 'schema/cases.schema.json'), 'utf8')));
assert(check(document).valid, 'MCP parameter header input schema rejected; no SDK was loaded');
if (action === '--check') assert.deepEqual(mcpParamHeaderFailures(document), [], 'MCP parameter header evidence contract rejected');

let raw;
if (language === 'ts') raw = await observe(document, process.env.PRISM_MCP_TS_DIST ?? resolve(root, '../prism-mcp-ts/dist/index.js'));
else {
  const bin = language === 'php' ? process.env.PRISM_MCP_PHP_BINARY ?? 'php' : process.env.PRISM_MCP_PY_BINARY ?? 'python';
  const nativeArgs = [...(language === 'php' ? ['-d', 'display_errors=stderr'] : []), join(root, 'tools/mcp-param-header', language === 'php' ? 'php.php' : 'py.py')];
  const result = spawnSync(bin, nativeArgs,
    { input: JSON.stringify(document), encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.stderr) process.stderr.write(result.stderr);
  assert.equal(result.status, 0, 'Native MCP parameter header observer did not complete');
  raw = JSON.parse(result.stdout);
}
assert.equal(raw.length, document.cases.length, 'Native MCP parameter header coverage changed');
const rows = raw.map((row, index) => {
  assert.equal(row.id, document.cases[index].id, 'Native MCP parameter header row identity changed');
  return { id: row.id, observed: observeOutcome(row.outcome) };
});

if (action === '--record') {
  for (const [index, row] of rows.entries()) {
    const entry = document.cases[index];
    entry.result[language] = row.observed;
    const values = languages.map((name) => entry.result[name]);
    entry.agrees = values.every((value) => value !== null) && values.every((value) => isDeepStrictEqual(value, values[0]));
  }
  writeFileSync(casesPath, JSON.stringify(document, null, 2).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n');
  console.log(`mcp-param-header ${language}: ${rows.length} recorded.`);
} else {
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(row.observed, expectedFor(document.cases[index], language), `${row.id}: prediction failed`);
    assert.deepEqual(row.observed, document.cases[index].result[language], `${row.id}: native MCP parameter header observation changed`);
  }
  console.log(`mcp-param-header ${language}: ${rows.length} executed; 0 changed; predictions and check passed.`);
}
