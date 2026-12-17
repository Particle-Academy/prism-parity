#!/usr/bin/env node
// A committed run artifact must be reproducible: recording the same build
// again produces the same rows, byte for byte (tools/row-provenance.mjs says
// where each value came from; this says the artifact is what that build does).
//
//   node tools/verify-recording.mjs <committed artifact> <fresh recording> --checkout <dir>
//
// The fresh recording is a recorder's artifact, or a plain {id: rows} map (a
// port's own corpus test). The checkout is the build it was recorded from: its
// HEAD must be the commit the committed artifact names.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function recordingFailures(committed, fresh, head) {
  const failures = [];
  if (head !== committed.sha) failures.push(`the checkout is at ${head}; the artifact names ${committed.sha}`);
  const rows = fresh && typeof fresh.rows === 'object' && fresh.rows !== null && typeof fresh.language === 'string' ? fresh.rows : fresh;
  if (fresh?.language !== undefined && (fresh.language !== committed.language || fresh.sha !== committed.sha)) {
    failures.push(`the fresh recording is ${fresh.language} ${fresh.sha}; the artifact is ${committed.language} ${committed.sha}`);
  }
  const want = Object.keys(committed.rows ?? {});
  if (want.length === 0) failures.push('the committed artifact records no rows');
  for (const id of want) {
    if (!Object.hasOwn(rows ?? {}, id)) failures.push(`${id}: not produced by this build`);
    else if (rows[id] !== committed.rows[id]) failures.push(`${id}: this build produces different bytes`);
  }
  for (const id of Object.keys(rows ?? {})) if (!want.includes(id)) failures.push(`${id}: produced by this build and missing from the artifact`);
  return failures;
}

function main() {
  const [committedPath, freshPath, flag, checkout] = process.argv.slice(2);
  if (!committedPath || !freshPath || flag !== '--checkout' || !checkout) {
    console.error('Usage: node tools/verify-recording.mjs <committed artifact> <fresh recording> --checkout <dir>');
    process.exit(1);
  }
  const committed = JSON.parse(readFileSync(committedPath, 'utf8'));
  const fresh = JSON.parse(readFileSync(freshPath, 'utf8'));
  const head = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const failures = recordingFailures(committed, fresh, head);
  if (failures.length > 0) {
    console.error(`Recording NOT reproduced: ${committedPath}\n${failures.map(line => `  - ${line}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Recording reproduced: ${committed.language} ${committed.sha}, ${Object.keys(committed.rows).length} rows identical.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
