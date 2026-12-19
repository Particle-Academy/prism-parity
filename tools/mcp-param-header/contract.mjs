import { isDeepStrictEqual } from 'node:util';

export const languages = ['php', 'ts', 'py'];

/** The outcome a row expects in one language: its prediction, or that language's own. */
export function expectedFor(row, language) {
  return row.prediction_by_language ? row.prediction_by_language[language] : row.prediction;
}

export function mcpParamHeaderFailures(document) {
  const failures = [];
  const seen = new Set();
  if (!document.cases?.length) failures.push('no MCP parameter header cases');
  for (const row of document.cases ?? []) {
    if (seen.has(row.id)) failures.push(`${row.id}: duplicate MCP parameter header identity`);
    seen.add(row.id);

    // The argument is JSON text, so each language reads it with its own JSON
    // decoder, as it would from the wire. It must at least be JSON.
    try {
      JSON.parse(row.given?.value_json);
    } catch {
      failures.push(`${row.id}: value_json is not JSON text`);
    }

    const shared = row.prediction !== undefined;
    const perLanguage = row.prediction_by_language !== undefined;
    if (shared === perLanguage) failures.push(`${row.id}: exactly one of prediction and prediction_by_language is required`);
    if (perLanguage) {
      // A per-language expectation states why the languages may differ, and
      // must actually differ: one that agrees everywhere is a shared prediction.
      if (typeof row.divergence !== 'string' || row.divergence.trim() === '') {
        failures.push(`${row.id}: a per-language prediction needs a divergence note`);
      }
      const values = languages.map((language) => row.prediction_by_language[language]);
      if (values.every((value) => isDeepStrictEqual(value, values[0]))) {
        failures.push(`${row.id}: a per-language prediction that is the same everywhere belongs in prediction`);
      }
    } else if (row.divergence !== undefined) {
      failures.push(`${row.id}: a divergence note belongs only on a per-language prediction`);
    }

    const complete = languages.every((language) => row.result?.[language] !== null && row.result?.[language] !== undefined);
    if (!complete) failures.push(`${row.id}: all native observations are required`);
    const agrees = complete && isDeepStrictEqual(row.result.php, row.result.ts) && isDeepStrictEqual(row.result.php, row.result.py);
    if (agrees !== row.agrees) failures.push(`${row.id}: agreement differs from native observations`);
    for (const language of languages) {
      if (!isDeepStrictEqual(row.result?.[language], expectedFor(row, language))) {
        failures.push(`${row.id}/${language}: prediction failed`);
      }
    }
  }
  return failures;
}

/**
 * The one normalisation applied to every language's raw output. A driver
 * reports the header it built (`header`, absent when none was built) or the
 * stable code it refused with (`refused`); anything else fails the row.
 */
export function observeOutcome(raw) {
  if (typeof raw?.refused === 'string') return { refused: raw.refused };
  if (raw && 'header' in raw && (raw.header === null || typeof raw.header === 'string')) return { header: raw.header };
  return { unexpected: String(raw?.error ?? 'no outcome') };
}
