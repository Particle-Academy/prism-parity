#!/usr/bin/env node
// Write a suite's per-language values from committed run artifacts, and the
// ledger that says where each one came from (tools/row-provenance.mjs).
//
//   node tools/apply-recordings.mjs <suite> <artifact>... [--hold <lang>=<id,id,...>]... [--expected "<what produced it>"]
//
// Each artifact is recordings/<suite>/<language>-<sha>.json, one per language.
// For every case and language:
//   - held (--hold): php keeps its value as a pinned expectation, described by
//     --expected; ts and py become null and unrecorded;
//   - otherwise the artifact's value for the case, recorded;
//   - a case the artifact does not have: null and unrecorded (php cannot be).
// `agrees` is true exactly when all three are recorded and byte-identical.
// The case file is edited as TEXT, one literal at a time (rubric criterion 7).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ledgerEntry, provenanceFailures } from './row-provenance.mjs';

const LANGUAGES = ['php', 'ts', 'py'];
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const suite = args.shift();
const artifacts = {};
const holds = { php: new Set(), ts: new Set(), py: new Set() };
let expected = null;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--hold') {
    const [language, ids] = args[++i].split('=');
    if (!holds[language]) throw new Error(`Unknown language in --hold: ${language}`);
    for (const id of ids.split(',').filter(Boolean)) holds[language].add(id);
  } else if (args[i] === '--expected') {
    expected = args[++i];
  } else {
    const match = new RegExp(`^recordings/${suite}/(php|ts|py)-([0-9a-f]{40})\\.json$`).exec(args[i]);
    if (!match) throw new Error(`An artifact is recordings/${suite}/<language>-<sha>.json; got ${args[i]}`);
    if (artifacts[match[1]]) throw new Error(`Two artifacts for ${match[1]}`);
    artifacts[match[1]] = { path: args[i], file: JSON.parse(readFileSync(join(root, args[i]), 'utf8')) };
  }
}
if (!suite || Object.keys(artifacts).length === 0) {
  console.error('Usage: node tools/apply-recordings.mjs <suite> <artifact>... [--hold <lang>=<ids>]... [--expected "<text>"]');
  process.exit(1);
}
if (holds.php.size > 0 && (expected === null || expected.trim() === '')) throw new Error('A php hold needs --expected, saying what produced the value.');

const path = join(root, 'suites', suite, 'cases.json');
let raw = readFileSync(path, 'utf8');
const document = JSON.parse(raw);
const ledger = { rows: {} };

/** The offset just past the JSON literal (a string, null, true or false) at `at`. */
function literalEnd(text, at) {
  for (const word of ['null', 'true', 'false']) if (text.startsWith(word, at)) return at + word.length;
  if (text[at] !== '"') throw new Error(`Expected a JSON literal at ${at}`);
  for (let i = at + 1; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '"') return i + 1;
  }
  throw new Error('Unterminated string in the case file.');
}

function replaceAfter(text, from, key, literal) {
  const at = text.indexOf(`"${key}": `, from) + `"${key}": `.length;
  return text.slice(0, at) + literal + text.slice(literalEnd(text, at));
}

const report = { recorded: 0, expected: 0, unrecorded: 0 };
for (const testCase of document.cases) {
  const sources = {};
  const values = {};
  for (const language of LANGUAGES) {
    const artifact = artifacts[language];
    if (holds[language].has(testCase.id)) {
      if (language === 'php') {
        values.php = testCase.rows.php;
        sources.php = { expected };
      } else {
        values[language] = null;
        sources[language] = { unrecorded: true };
      }
    } else if (artifact && typeof artifact.file.rows?.[testCase.id] === 'string') {
      values[language] = artifact.file.rows[testCase.id];
      sources[language] = ledgerEntry(artifact.path, values[language]);
    } else if (language === 'php') {
      throw new Error(`${testCase.id}: php is neither recorded nor held`);
    } else {
      values[language] = null;
      sources[language] = { unrecorded: true };
    }
    report[Object.keys(sources[language])[0]] += 1;
  }
  const allRecorded = LANGUAGES.every(language => typeof sources[language].recorded === 'string');
  const agrees = allRecorded && values.php === values.ts && values.php === values.py;
  const at = raw.indexOf(`"id": "${testCase.id}"`);
  if (at < 0) throw new Error(`${testCase.id} not found as text`);
  const rowsAt = raw.indexOf('"rows": ', at);
  for (const language of LANGUAGES) raw = replaceAfter(raw, rowsAt, language, JSON.stringify(values[language]));
  raw = replaceAfter(raw, at, 'agrees', String(agrees));
  ledger.rows[testCase.id] = sources;
}

const failures = provenanceFailures(suite, JSON.parse(raw), ledger, file => JSON.parse(readFileSync(join(root, file), 'utf8')));
if (failures.length > 0) throw new Error(`The result would not pass the provenance check:\n${failures.join('\n')}`);
writeFileSync(path, raw);
writeFileSync(join(root, 'suites', suite, 'provenance.json'), `${JSON.stringify(ledger, null, 2)}\n`);
console.error(`Applied ${suite}: ${report.recorded} values recorded, ${report.expected} pinned expectations, ${report.unrecorded} unrecorded.`);
