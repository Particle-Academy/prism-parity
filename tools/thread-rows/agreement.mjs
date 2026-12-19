// harness-thread-rows records each language's rows beside an `agrees` flag.
// The flag is checked against the recordings, never asserted beside them: it
// is true exactly when every language recorded its rows and all of them equal
// the reference's.
const LANGUAGES = ['php', 'ts', 'py'];

export function threadRowsFailures(document) {
  const failures = [];
  for (const row of document.cases ?? []) {
    const rows = row.rows ?? {};
    if (typeof row.agrees !== 'boolean') { failures.push(`${row.id}: agrees must be true or false`); continue; }
    const recorded = LANGUAGES.filter((language) => typeof rows[language] === 'string');
    const same = recorded.length === LANGUAGES.length && LANGUAGES.every((language) => rows[language] === rows.php);
    if (row.agrees) {
      for (const language of LANGUAGES) {
        if (typeof rows[language] !== 'string') failures.push(`${row.id}: agrees is true but ${language} is not recorded`);
        else if (rows[language] !== rows.php) failures.push(`${row.id}: agrees is true but ${language} differs from php`);
      }
    } else if (same) {
      failures.push(`${row.id}: agrees is false but every language recorded the same rows`);
    }
  }
  return failures;
}
