#!/usr/bin/env node
// A port's corpus test reads its OWN vendored copy of a suite. If that copy is
// not the suite, the port is tested against rows the corpus no longer holds,
// and a recording made through it is a recording of a different suite. Each
// copy must equal suites/<suite>/cases.json byte for byte, CRLF read as LF
// (a checkout's line-ending conversion is not a change to the copy).
//
//   node tools/vendored-copies.mjs <suite> <lang>=<path to the port's copy>...

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareCorpusContent } from './corpus-content.mjs';

/** What differs between a port's copy and the suite, read for a person: version, cases added or missing, cases changed. */
export function copyFailures(suiteText, copyText) {
  // A checkout may turn LF into CRLF (core.autocrlf); the committed bytes are what is compared.
  const lf = text => text.replaceAll('\r\n', '\n');
  if (compareCorpusContent(Buffer.from(lf(suiteText)), Buffer.from(lf(copyText))).matches) return [];
  let suite;
  let copy;
  try {
    suite = JSON.parse(suiteText);
    copy = JSON.parse(copyText);
  } catch {
    return ['the copy is not the suite, and is not JSON'];
  }
  const failures = [];
  if (copy.version !== suite.version) failures.push(`the copy is version ${copy.version ?? '(none)'}; the suite is ${suite.version}`);
  const byId = cases => new Map((cases ?? []).map(entry => [entry.id, JSON.stringify(entry)]));
  const want = byId(suite.cases);
  const have = byId(copy.cases);
  const missing = [...want.keys()].filter(id => !have.has(id));
  const extra = [...have.keys()].filter(id => !want.has(id));
  const changed = [...want.keys()].filter(id => have.has(id) && have.get(id) !== want.get(id));
  if (missing.length > 0) failures.push(`missing ${missing.length} case(s): ${missing.join(', ')}`);
  if (extra.length > 0) failures.push(`holds ${extra.length} case(s) the suite does not: ${extra.join(', ')}`);
  if (changed.length > 0) failures.push(`${changed.length} case(s) differ: ${changed.join(', ')}`);
  if (failures.length === 0) failures.push('the bytes differ outside the cases');
  return failures;
}

function main() {
  const [suite, ...copies] = process.argv.slice(2);
  if (!suite || copies.length === 0 || copies.some(entry => !/^(php|ts|py)=.+/.test(entry))) {
    console.error('Usage: node tools/vendored-copies.mjs <suite> <lang>=<path>...');
    process.exit(1);
  }
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const suiteText = readFileSync(join(root, 'suites', suite, 'cases.json'), 'utf8');
  let failed = 0;
  for (const entry of copies) {
    const [language, ...rest] = entry.split('=');
    const path = rest.join('=');
    const failures = copyFailures(suiteText, readFileSync(path, 'utf8'));
    if (failures.length > 0) {
      failed += 1;
      console.error(`${suite} ${language} copy is NOT the suite (${path}):\n${failures.map(line => `  - ${line}`).join('\n')}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`Vendored copies current: ${suite} in ${copies.length} port(s).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
