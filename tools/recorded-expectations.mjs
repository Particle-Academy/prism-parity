// Expectations recorded per language, for the per-case oracles under tools/.
// Each case holds expected_by_language (every language's OWN recorded report,
// null until recorded) and agrees; nothing is shared between languages.

// The expectation a language is judged against: that language's OWN recorded
// report (null: none yet). There is no shared column: a value copied from
// another language's recording is what row provenance forbids.
export const expectationFor = (entry, language) => entry.expected_by_language?.[language] ?? null;

export const applies = (entry, language) => !entry.skip?.[language];

// agrees, recomputed: every language the case applies to has a recorded value,
// and the values are identical.
export function agreesFor(spec, entry) {
  const values = spec.languages.filter(language => applies(entry, language)).map(language => expectationFor(entry, language));
  return values.every(value => value !== null) && values.every(value => JSON.stringify(value) === JSON.stringify(values[0]));
}

// The shape of the cases themselves, refused before any report is judged.
export function caseFailures(spec) {
  const failures = [];
  for (const entry of spec.cases) {
    if ('expected' in entry) failures.push(`${entry.id}: the shared expected column is refused: each language is pinned to its own recording in expected_by_language`);
    const byLanguage = entry.expected_by_language;
    if (!byLanguage || typeof byLanguage !== 'object') {
      failures.push(`${entry.id}: expected_by_language is required`);
      continue;
    }
    for (const language of spec.languages) {
      if (!(language in byLanguage)) failures.push(`${entry.id}: expected_by_language has no ${language} entry (null when not yet recorded)`);
      else if (!applies(entry, language) && byLanguage[language] !== null) failures.push(`${entry.id}: ${language} skips this case, so it has no recorded value`);
    }
    for (const language of Object.keys(byLanguage)) if (!spec.languages.includes(language)) failures.push(`${entry.id}: expected_by_language names an unknown language ${language}`);
    if (typeof entry.agrees !== 'boolean') failures.push(`${entry.id}: agrees is required`);
    else if (entry.agrees !== agreesFor(spec, entry)) failures.push(`${entry.id}: agrees says ${entry.agrees}, but the recorded values say ${agreesFor(spec, entry)}`);
    if (entry.divergence !== undefined && entry.agrees !== false) failures.push(`${entry.id}: a documented divergence cannot agree`);
  }
  return failures;
}
