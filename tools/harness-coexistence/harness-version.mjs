import fs from 'node:fs';
import { join } from 'node:path';

// The version of the TS harness runtime under test, read from its own
// manifest: a source checkout, a published tarball and an installed package
// all carry it. Anything that is not the harness, or has no readable version,
// fails rather than being guessed at.
export function harnessVersion(root = process.env.PRISM_HARNESS_TS) {
  const manifest = JSON.parse(fs.readFileSync(join(root, 'package.json'), 'utf8'));
  if (manifest.name !== '@particle-academy/prism-harness' || !/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(manifest.version ?? '')) throw Error('Cannot identify the harness runtime under test');
  return manifest.version;
}

// Whether `version` is at or after the release `floor` ([major, minor, patch]).
export function atLeast(version, floor) {
  const parts = version.split(/[-+]/)[0].split('.').map(Number);
  for (const [index, value] of floor.entries()) if (parts[index] !== value) return parts[index] > value;
  return true;
}
