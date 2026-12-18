// Suites whose per-language outcomes were written beside the expectation by
// hand, with no recorded run behind them, and whose `agrees` was computed from
// those. Both columns are gone: each port checks its behaviour against
// `expected` in its own corpus test, and agreement is not claimed here. A
// result column comes back only with a recorder and a provenance ledger
// (the row-provenance check, tools/row-provenance.mjs, which lands with the thread-rows wire-id corpus), at which point the suite leaves this list.
export const EXPECTED_ONLY = new Set(['harness-approval-pairing', 'harness-agent-binding', 'harness-tool-policy']);

/** A case in an expected-only suite carrying a `result` or `agrees` column. */
export function authoredColumnFailures(document) {
  const failures = [];
  for (const row of document.cases ?? []) {
    for (const column of ['result', 'agrees']) {
      if (Object.hasOwn(row, column)) failures.push(`${row.id}: the ${column} column is refused: no recorded run backs it (record it with a recorder and the row-provenance check)`);
    }
  }
  return failures;
}
