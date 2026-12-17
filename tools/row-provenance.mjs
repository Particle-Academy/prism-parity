#!/usr/bin/env node
// Row provenance: every per-language value in a corpus that keeps a
// `provenance.json` beside its cases came from a recorded run, or says plainly
// that it did not.
//
// Incident (harness-thread-rows 0.10.0, parity #164): the ts and py values of
// 18 rows were written as copies of the php value by the script that pinned
// the expectation, and every one of them said `agrees: true`. Nothing failed:
// the rows were consistent with each other, which is all a comparison can see.
// A value that no language produced is not a measurement, and a row built from
// one cannot agree.
//
// For each case and each language the ledger says one of:
//   {"recorded": "<artifact path>", "sha256": "<hex of the value's UTF-8>"}
//       the artifact is recordings/<suite>/<language>-<40-hex sha>.json, written
//       from a recorder's own output, with language, recorder, repo and sha;
//       its rows[<id>] must equal the value byte for byte;
//   {"expected": "<what produced it>"}
//       php only: a pinned expectation no PHP build has recorded yet;
//   {"unrecorded": true}
//       the value is null.
// A row whose languages are not all recorded cannot say `agrees: true`; a row
// whose languages are all recorded says `agrees` exactly when the values are
// byte-identical.
//
//   node tools/row-provenance.mjs            check every suite with a ledger

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LANGUAGES = ['php', 'ts', 'py'];
const SHA = /^[0-9a-f]{40}$/;
const sha256 = value => createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');

/**
 * @param {string} suite
 * @param {{cases: Array<{id: string, agrees: boolean, rows: Record<string, string|null>}>}} document
 * @param {{rows: Record<string, Record<string, object>>}} ledger
 * @param {(path: string) => any} readArtifact  null when the file does not exist
 * @returns {string[]} failures
 */
export function provenanceFailures(suite, document, ledger, readArtifact) {
  const failures = [];
  const artifacts = new Map();
  const artifact = path => {
    if (!artifacts.has(path)) artifacts.set(path, readArtifact(path));
    return artifacts.get(path);
  };
  const ids = new Set();
  for (const entry of document.cases ?? []) {
    ids.add(entry.id);
    const sources = ledger.rows?.[entry.id];
    if (!sources || typeof sources !== 'object') {
      failures.push(`${entry.id}: no provenance`);
      continue;
    }
    let recorded = 0;
    for (const language of LANGUAGES) {
      const at = `${entry.id}/${language}`;
      const value = entry.rows?.[language];
      const source = sources[language];
      if (!source || typeof source !== 'object') {
        failures.push(`${at}: no provenance for this value`);
        continue;
      }
      if (value === null || value === undefined) {
        if (source.unrecorded !== true) failures.push(`${at}: a null value must be marked unrecorded`);
        continue;
      }
      if (source.unrecorded === true) {
        failures.push(`${at}: marked unrecorded, but the row holds a value`);
        continue;
      }
      if (typeof source.expected === 'string') {
        if (language !== 'php') failures.push(`${at}: only php may hold a pinned expectation; ${language} is recorded or null`);
        else if (source.expected.trim() === '') failures.push(`${at}: a pinned expectation says what produced it`);
        continue;
      }
      if (typeof source.recorded !== 'string') {
        failures.push(`${at}: the value is neither recorded, a pinned expectation, nor marked unrecorded`);
        continue;
      }
      const match = new RegExp(`^recordings/${suite}/(php|ts|py)-([0-9a-f]{40})\\.json$`).exec(source.recorded);
      if (!match || match[1] !== language) {
        failures.push(`${at}: the recording must be recordings/${suite}/${language}-<40-hex sha>.json; got ${source.recorded}`);
        continue;
      }
      const file = artifact(source.recorded);
      if (!file) {
        failures.push(`${at}: the recording ${source.recorded} is not committed`);
        continue;
      }
      if (file.language !== language || file.sha !== match[2] || !SHA.test(file.sha ?? '') || typeof file.recorder !== 'string' || typeof file.repo !== 'string') {
        failures.push(`${at}: ${source.recorded} must name its language (${language}), the recorder, the repo and the sha in its name`);
        continue;
      }
      if (file.rows?.[entry.id] !== value) {
        failures.push(`${at}: the value is not what ${source.recorded} recorded`);
        continue;
      }
      if (source.sha256 !== sha256(value)) {
        failures.push(`${at}: the value's sha256 is not the one the ledger records`);
        continue;
      }
      recorded += 1;
    }
    if (recorded === LANGUAGES.length) {
      const same = entry.rows.php === entry.rows.ts && entry.rows.php === entry.rows.py;
      if (entry.agrees !== same) failures.push(`${entry.id}: agrees is ${entry.agrees}, and the recorded values ${same ? 'are' : 'are not'} byte-identical`);
    } else if (entry.agrees === true) {
      failures.push(`${entry.id}: agrees is true, and not every language is recorded`);
    }
  }
  for (const id of Object.keys(ledger.rows ?? {})) {
    if (!ids.has(id)) failures.push(`${id}: provenance for a case the corpus does not have`);
  }
  return failures;
}

export function ledgerEntry(path, value) {
  return { recorded: path, sha256: sha256(value) };
}

/**
 * The suites that must keep a ledger. A suite is added here once every value in
 * it has provenance, and never taken out: a suite that drops its ledger fails.
 */
export const ENFORCED = ['harness-thread-rows'];

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const kept = readdirSync(join(root, 'suites')).filter(name => existsSync(join(root, 'suites', name, 'provenance.json')));
  const suites = [...new Set([...ENFORCED, ...kept])].sort();
  let failed = 0;
  let rows = 0;
  let recorded = 0;
  for (const suite of suites) {
    const ledgerFile = join(root, 'suites', suite, 'provenance.json');
    if (!existsSync(ledgerFile)) {
      failed += 1;
      process.stderr.write(`Row provenance FAILED for ${suite}: the suite must keep suites/${suite}/provenance.json\n`);
      continue;
    }
    const document = JSON.parse(readFileSync(join(root, 'suites', suite, 'cases.json'), 'utf8'));
    const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    const failures = provenanceFailures(suite, document, ledger, path => {
      const file = join(root, path);
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    });
    if (failures.length > 0) {
      failed += 1;
      process.stderr.write(`Row provenance FAILED for ${suite}:\n${failures.map(line => `  - ${line}`).join('\n')}\n`);
      continue;
    }
    const values = Object.values(ledger.rows).flatMap(sources => LANGUAGES.map(language => sources[language]));
    const held = values.filter(source => typeof source.recorded === 'string').length;
    rows += document.cases.length;
    recorded += held;
    process.stdout.write(`${suite}: ${document.cases.length} rows; ${held} values recorded, ${values.filter(source => typeof source.expected === 'string').length} pinned expectations, ${values.filter(source => source.unrecorded === true).length} unrecorded\n`);
  }
  if (failed > 0) process.exit(1);
  // The recorded count is a positive work count (gate `provenance`): a ledger
  // with nothing recorded in it checks nothing.
  process.stdout.write(`Row provenance passed: ${suites.length} suite(s), ${rows} row(s), ${recorded} value(s) recorded.\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
