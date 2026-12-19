#!/usr/bin/env node
// Build suites/mcp-param-header/cases.json from the reference's vectors file.
//
//   node tools/mcp-param-header/import-vectors.mjs <vectors.json> <sha256>
//
// The file must hash to the sha256 given, so the rows imported are the rows
// that were reviewed. Each vector row is:
//   type        "string" | "integer" | "boolean", the schema type of `v`
//   value       the argument. Its EXACT source text in the file becomes the
//               row's value_json, so 3.0, -0.0, 1.5e+300 and integers beyond
//               2^53 reach each language as written; a parsed number would not
//   one of      header: string | null, or refused: <code>   (all languages)
//               outcomes: { php, ts, py } of those          (with `note`)
//   note        required with outcomes, saying why the languages differ
// Result columns start empty; `node tools/mcp-param-header.mjs <lang> --record`
// fills them from native execution.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

// The whole cases document the vectors give, before any column is recorded.
// Exported so a test can hold the committed corpus to the committed vectors.
export function buildDocument(bytes, sha256, version = readFileSync(join(root, 'VERSION'), 'utf8').trim()) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  assert.equal(actual, sha256, `vectors file hashes to ${actual}, not the sha256 given`);
  // Each row's `value`, as the characters the file holds for it. The reviver's
  // source text is what keeps a number's form; a structured value has none, and
  // re-encoding it loses nothing because it holds no numbers in these vectors.
  const sources = [];
  const vectors = JSON.parse(bytes.toString('utf8'), function (key, value, context) {
    if (key === 'value' && this && typeof this === 'object' && 'type' in this) {
      sources.push(context?.source !== undefined ? context.source : JSON.stringify(value));
    }
    return value;
  });
  assert(Array.isArray(vectors.rows) && vectors.rows.length > 0, 'vectors file has no rows');

  const languages = ['php', 'ts', 'py'];
  const outcome = (row, where) => {
    if (typeof row.refused === 'string') return { refused: row.refused };
    assert('header' in row && (row.header === null || typeof row.header === 'string'), `${where}: no header or refused`);
    return { header: row.header };
  };
  const ascii = (text) => text.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

  const noteFor = (type, expected) => {
    if ('refused' in expected) return `Hostile: a value that is not ${/^[aeiou]/.test(type) ? "an" : "a"} ${type} where the schema declares one is refused, not turned into a header.`;
    if (expected.header === null) return 'A value the declared type cannot carry, or an absent one, adds no header at all.';
    return expected.header.startsWith('=?base64?')
      ? 'Hostile: a model-chosen value with a line break, a control or non-ASCII character, edge whitespace or the encoded-form prefix travels encoded, so it cannot add a header line or pass for an encoded value.'
      : 'A plain printable value is placed in the header as written.';
  };

  // A per-language row is described by what EVERY language does with it, never
  // by one column: these rows exist because the languages differ. The written
  // number is read exactly from its text, so a header carrying a number the
  // decoder rounded is told apart from one carrying the number as written.
  const perLanguageNote = (type, valueJson, byLanguage) => {
    const integerText = /^(-?\d+)(?:\.0+)?$/.exec(valueJson);
    assert(type === 'integer' && integerText, `per-language rows are integers written as whole numbers, not ${valueJson}`);
    const written = BigInt(integerText[1]);
    const outcomes = Object.values(byLanguage);
    const sent = outcomes.filter((outcome) => typeof outcome.header === 'string');
    assert(sent.every((outcome) => /^-?\d+$/.test(outcome.header)), 'a per-language row sends integer headers only');
    const floatLiteral = /[.eE]/.test(valueJson);
    const decoded = Number(valueJson);
    // Each language's own exact-integer limit, as the packages apply it: a
    // refusal is only described as a limit when the value is beyond it.
    // TypeScript: beyond 2^53-1. PHP: an integer literal outside int64, or a
    // float literal beyond 2^53. Python: a float literal beyond 2^53; it holds
    // every integer exactly.
    const magnitude = (value) => (value < 0n ? -value : value);
    const beyondLimit = {
      ts: () => magnitude(BigInt(decoded)) > 2n ** 53n - 1n,
      php: () => (floatLiteral ? magnitude(BigInt(decoded)) > 2n ** 53n : written > 2n ** 63n - 1n || written < -(2n ** 63n)),
      py: () => floatLiteral && magnitude(BigInt(decoded)) > 2n ** 53n,
    };
    const refusedOthers = Object.entries(byLanguage)
      .filter(([, outcome]) => typeof outcome.header !== 'string')
      .every(([language, outcome]) => typeof outcome.refused === 'string' && beyondLimit[language]());
    // Each note is written only when every clause of it holds for every language.
    // Hostile: a float literal the decoder rounds, every sender sends that
    // rounded number, never the written one, and every other language refuses a
    // value beyond its limit. Boundary: an integer at or beyond 2^53 the decoder
    // did not round, that every sender sends as written, and every other
    // language refuses beyond its limit.
    const rounded = floatLiteral && Number.isInteger(decoded) && BigInt(decoded) !== written ? BigInt(decoded) : null;
    if (sent.length > 0 && refusedOthers && rounded !== null && sent.every((outcome) => BigInt(outcome.header) === rounded)) {
      return 'Hostile: a number literal the JSON decoder rounds before the client sees it, so no language sends it as written: a language sends the decoded number or refuses it as beyond its own exact-integer limit.';
    }
    const atOrBeyond = written >= 2n ** 53n || written <= -(2n ** 53n);
    if (sent.length > 0 && refusedOthers && atOrBeyond && rounded === null && sent.every((outcome) => BigInt(outcome.header) === written)) {
      return 'Boundary: an integer at or beyond 2^53. Each language either sends the number its JSON decoder produced, here the number as written, or refuses one beyond its own exact-integer limit.';
    }
    throw new assert.AssertionError({ message: `no per-language note fits the outcomes for ${valueJson}: ${JSON.stringify(byLanguage)}` });
  };

  const cases = vectors.rows.map((row, index) => {
    const id = `mph-${String(index + 1).padStart(4, '0')}`;
    assert(['string', 'integer', 'boolean'].includes(row.type), `${id}: unknown type`);
    assert.equal(sources.length, vectors.rows.length, 'every row needs a value');
    const valueJson = row.value_json ?? sources[index];
    assert.equal(typeof valueJson, 'string', `${id}: value_json must be JSON text`);
    JSON.parse(valueJson);

    const entry = { id, title: ascii(`${row.type} given ${valueJson}`).slice(0, 120), since: version };
    const perLanguage = row.outcomes ?? row.by_language;
    if (perLanguage) {
      assert(typeof row.note === 'string' && row.note.trim() !== '', `${id}: a per-language row needs a note`);
      const byLanguage = Object.fromEntries(languages.map((language) => [language, outcome(perLanguage[language] ?? {}, `${id}/${language}`)]));
      Object.assign(entry, {
        notes: perLanguageNote(row.type, valueJson, byLanguage),
        given: { kind: 'mirror', type: row.type, value_json: valueJson },
        prediction_by_language: byLanguage,
        divergence: row.note,
      });
    } else {
      const expected = outcome(row, id);
      Object.assign(entry, {
        notes: row.note ?? noteFor(row.type, expected),
        given: { kind: 'mirror', type: row.type, value_json: valueJson },
        prediction: expected,
      });
    }
    entry.result = { php: null, ts: null, py: null };
    entry.agrees = false;
    return entry;
  });

  const document = {
    suite: 'mcp-param-header',
    schema_version: 1,
    corpus_version: version,
    generated_by: `tools/mcp-param-header/import-vectors.mjs from vectors sha256 ${sha256}`,
    scope: 'The Mcp-Param-V header MirroredParameters builds for one call, from a tool whose one property v carries x-mcp-header, for each argument value.',
    cases,
  };
  return document;
}

export const encodeDocument = (document) => JSON.stringify(document, null, 2).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, sha256] = process.argv.slice(2);
  assert(path && /^[0-9a-f]{64}$/.test(sha256 ?? ''), 'Usage: node tools/mcp-param-header/import-vectors.mjs <vectors.json> <sha256>');
  const document = buildDocument(readFileSync(path), sha256);
  writeFileSync(join(root, 'suites/mcp-param-header/cases.json'), encodeDocument(document));
  console.log(`mcp-param-header: ${document.cases.length} cases imported from ${sha256}.`);
}
