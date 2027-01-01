import { isDeepStrictEqual } from 'node:util';

// A tool error has two forms: PHP raises it, the ports return it with isError.
// The prediction names what both must share. Anything else, a port that returns
// the text without isError included, stays as it is and so fails the prediction.
export function predicted(observed) {
  const raised = observed?.status === 'raised' && observed.error === 'tool_call_failed';
  const returned = observed?.status === 'returned' && observed.isError === true;
  return raised || returned ? { reportedAs: 'error', bytes: observed.bytes } : observed;
}

export function mcpBehaviorFailures(document) {
  const failures = [];
  const seen = new Set();
  if (!document.cases?.length) failures.push('no MCP behavior cases');
  for (const row of document.cases ?? []) {
    if (seen.has(row.id)) failures.push(`${row.id}: duplicate MCP behavior identity`);
    seen.add(row.id);
    const complete = ['php', 'ts', 'py'].every(language => row.result?.[language] !== null && row.result?.[language] !== undefined);
    if (!complete) failures.push(`${row.id}: all native observations are required`);
    const agrees = complete && isDeepStrictEqual(row.result.php, row.result.ts) && isDeepStrictEqual(row.result.php, row.result.py);
    if (agrees !== row.agrees) failures.push(`${row.id}: agreement differs from native observations`);
    for (const language of ['php', 'ts', 'py']) {
      if (!isDeepStrictEqual(predicted(row.result?.[language]), row.prediction)) failures.push(`${row.id}/${language}: independent prediction failed`);
    }
  }
  return failures;
}
