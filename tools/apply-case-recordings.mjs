// Write recorded reports into a per-case oracle's cases file (one whose cases
// carry expected_by_language and agrees; see tools/recorded-expectations.mjs).
// Each artifact's rows become that artifact's language's values, verbatim;
// agrees is recomputed. A value is only ever written from its own language's
// artifact, and the result must pass the shape check before it is written.
//
//   node tools/apply-case-recordings.mjs <cases.json> <artifact.json>...
import fs from 'node:fs';
import { agreesFor, applies, caseFailures } from './recorded-expectations.mjs';

const [casesPath, ...artifacts] = process.argv.slice(2);
if (!casesPath || artifacts.length === 0) {
  console.error('Usage: node tools/apply-case-recordings.mjs <cases.json> <artifact.json>...');
  process.exit(3);
}
const spec = JSON.parse(fs.readFileSync(casesPath, 'utf8'));
for (const artifactPath of artifacts) {
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
  if (!spec.languages.includes(artifact.language) || !/^[0-9a-f]{40}$/.test(artifact.sha ?? '')) {
    console.error(`${artifactPath}: not a run artifact of a language this file names`);
    process.exit(2);
  }
  for (const entry of spec.cases) {
    if (!applies(entry, artifact.language)) continue;
    if (!(entry.id in artifact.rows)) {
      console.error(`${artifactPath}: no recorded report for ${entry.id}`);
      process.exit(2);
    }
    entry.expected_by_language[artifact.language] = artifact.rows[entry.id];
  }
}
for (const entry of spec.cases) entry.agrees = agreesFor(spec, entry);
const failures = caseFailures(spec);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(2);
}
fs.writeFileSync(casesPath, `${JSON.stringify(spec, null, 2)}\n`);
console.error(`Applied ${artifacts.length} recording(s) to ${casesPath}.`);
