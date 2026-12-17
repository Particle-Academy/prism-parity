// Per-language verdicts for an output-only oracle: every language is judged,
// and one failing never hides another's verdict.
export function judgeEach(languages, judgeLanguage, reports) {
  const verdicts = {};
  for (const language of languages) {
    try {
      if (!reports[language] || typeof reports[language] !== 'object') throw new Error(`${language}: no report`);
      judgeLanguage(language, reports[language]);
      verdicts[language] = null;
    } catch (error) {
      verdicts[language] = error;
    }
  }
  return verdicts;
}

export function verdictLines(label, verdicts) {
  return Object.entries(verdicts).map(([language, error]) => error === null ? `${language}: ${label} PASS` : `${language}: ${label} FAIL ${String(error.message).split('\n')[0]}`);
}

export function throwOnFailure(label, verdicts) {
  const failed = Object.values(verdicts).filter(error => error !== null);
  if (failed.length > 0) {
    const error = new Error(`${label} oracle: ${failed.length} of ${Object.keys(verdicts).length} languages failed\n${verdictLines(label, verdicts).join('\n')}\n\n${failed.map(entry => entry.message).join('\n\n')}`);
    error.verdicts = verdicts;
    throw error;
  }
}

// Canonical JSON: object keys sorted at every depth, no whitespace.
export function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
