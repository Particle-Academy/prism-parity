import { isDeepStrictEqual } from 'node:util';

const languages = ['php', 'ts', 'py'];

// A high surrogate directly before a low one is one character in a UTF-16
// language and two encoded surrogates in PHP, so the same list would not be the
// same input. Refused, rather than compared.
function pairedSurrogates(points) {
  return points.some((point, index) => point >= 0xD800 && point <= 0xDBFF && points[index + 1] >= 0xDC00 && points[index + 1] <= 0xDFFF);
}

export function mcpFrameHeaderFailures(document) {
  const failures = [];
  const seen = new Set();
  if (!document.cases?.length) failures.push('no MCP frame header cases');
  for (const row of document.cases ?? []) {
    if (seen.has(row.id)) failures.push(`${row.id}: duplicate MCP frame header identity`);
    seen.add(row.id);
    for (const field of ['server', 'tool']) {
      if (pairedSurrogates(row.given?.[field] ?? [])) failures.push(`${row.id}: ${field} writes a surrogate pair as two code points`);
    }
    const complete = languages.every((language) => row.result?.[language] !== null && row.result?.[language] !== undefined);
    if (!complete) failures.push(`${row.id}: all native observations are required`);
    const agrees = complete && isDeepStrictEqual(row.result.php, row.result.ts) && isDeepStrictEqual(row.result.php, row.result.py);
    if (agrees !== row.agrees) failures.push(`${row.id}: agreement differs from native observations`);
    for (const language of languages) {
      if (!isDeepStrictEqual(row.result?.[language], row.prediction)) failures.push(`${row.id}/${language}: independent prediction failed`);
    }
  }
  return failures;
}

/**
 * The one normalisation applied to every language's raw output: cut to the
 * opening tag, take the header line, replace its own trailing id with NONCE,
 * and say whether exactly one frame is closed by that same id.
 */
export function observeFrame(text) {
  const start = text.indexOf('<untrusted-tool-output ');
  if (start < 0) return { header: null, closed: false };
  const lines = text.slice(start).split('\n');
  const header = lines[0];
  const nonce = /id="([0-9a-f]{16})">$/.exec(header)?.[1];
  if (!nonce) return { header, closed: false };
  const frame = lines.join('\n');
  const closed = lines[lines.length - 1] === `</untrusted-tool-output id="${nonce}">`
    && frame.split('<untrusted-tool-output ').length === 2
    && frame.split('</untrusted-tool-output').length === 2;
  return { header: `${header.slice(0, -`id="${nonce}">`.length)}id="NONCE">`, closed };
}
