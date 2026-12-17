// Verdicts come from each tool, not from the wrapper. Positive work counts
// prevent an empty discovery from looking like a successful invocation.
export const gates = {
  satellitePolicy: { verdict: /^satellite-policy (?:php|ts|py): 232 executed; 0 changed; independent predictions and check passed\.$/m },
  mcpBehavior: { verdict: /^mcp-behavior (?:php|ts|py): [1-9]\d* executed; 0 changed; independent predictions and check passed\.$/m },
  harnessToolList: { verdict: /^OK \(28 tests, [1-9]\d* assertions\)$/m },
  lockIdentityRecovery: { verdict: /^Lock identity recovery passed: 1 live owner held; 1 dead owner recovered; 3 foreign\/unknown rows held; 0 foreign PID probes; (?:1 native contexts on (?:linux|darwin)|3 measured Windows contexts; no-job unmeasured-with-membership-evidence on win32|4 measured Windows contexts; no-job verified-absent on win32)\.$/m },
  lockPrimitives: { verdict: /^Lock directory primitives passed: 5 required rows on (?:linux|darwin|win32)\.$/m },
  publishedLockCoexistence: { verdict: /^Published lock coexistence passed: 6 new-directory rows; 0 callbacks; 0 unlink\/rename attempts; 3 active reclaim controls\.$/m },
  catalog: { verdict: /^Catalog currency passed: [1-9]\d* visible repositories, [1-9]\d* published distributions, \d+ planned distributions, \d+ reviewed exclusions, \d+ declared private envelopes; 0 unclassified, 0 unchecked public repositories\.$/m },
  failedSteps: { verdict: /^Failed-step corpus passed: [1-9]\d* cases executed in all 3 languages; 0 skipped; published artifacts\.$/m },
  guards: { verdict: /^Corpus guards passed \([1-9]\d* files scanned\)\.$/m },
  parity: { verdict: /^Parity check passed: [1-9]\d* languages, [1-9]\d* mirrors enforced\.$/m },
  copies: { verdict: /^Corpus copies are current\.$/m },
  // The hazard count is a POSITIVE WORK COUNT. Criterion 8 is claim-gated:
  // strip the padded identifiers AND every claim to them and it goes quiet
  // rather than red, so the rubric alone can exit zero having checked nothing.
  // Requiring at least one here means the corpora cannot ALL stop fuzzing
  // identifiers and still report success. Measured, not assumed: scrubbing every
  // security corpus leaves the rubric green at 0 and fails this gate. It is a
  // corpus-wide floor and not a per-suite one — scrubbing only the three suites
  // that claim a hazard leaves three rows elsewhere and passes.
  rubric: { verdict: /^Trust rubric passed: [1-9]\d* security corpus\/corpora, [1-9]\d* adversarial row\(s\), [1-9]\d* identifier value\(s\) wearing a hazard\.$/m },
  // Every value of a ledgered suite came from a committed run artifact, or says
  // it did not (tools/row-provenance.mjs, rubric criterion 9).
  provenance: { verdict: /^Row provenance passed: [1-9]\d* suite\(s\), [1-9]\d* row\(s\), [1-9]\d* value\(s\) recorded\.$/m },
  // A committed run artifact re-recorded from the build it names (tools/verify-recording.mjs).
  recording: { verdict: /^Recording reproduced: (?:php|ts|py) [0-9a-f]{40}, [1-9]\d* rows identical\.$/m },
  // Each port's vendored copy of a suite is the suite (tools/vendored-copies.mjs).
  vendoredCopy: { verdict: /^Vendored copies current: [a-z0-9-]+ in [1-9]\d* port\(s\)\.$/m },
  nodeTests: { verdict: /^# pass [1-9]\d*$/m },
  phpTests: { verdict: /^[1-9]\d* passed, 0 failed$/m },
  pythonTests: { verdict: /(?:^|\s)[1-9]\d* passed(?:,| in |\s*={2,})/m },
  mypy: { verdict: /^Success: no issues found in [1-9]\d* source files?$/m },
  ruff: { verdict: /^All checks passed!$/m },
  goldens: { verdict: /^All goldens current\.$/m },
  reference: { verdict: /^Reference runner completed: [1-9]\d* executed, \d+ skipped\.$/m },
  crossCheck: { verdict: /^Cross-check passed: [1-9]\d* cases passed in every language .+; \d+ cases have skips and are not counted as verified /m },
  factcheck: { verdict: /^PASS \(\d+ warning\(s\)\)$/m },
  allowlist: { verdict: /\b[1-9]\d* direct dependencies, all approved\b/m },
  remote: { verdict: /^Remote alignment passed\.$/m },
  pins: { verdict: /^Visited [1-9]\d* repos, [1-9]\d* workflow files; [1-9]\d* reference Particle-Academy\/\.github\.\nExpected pin: Particle-Academy\/\.github@[0-9a-f]{40}\n0 offending workflow file\(s\)\.$/m },
  pinInventory: { verdict: /^Shared-check inventory: [1-9]\d* repos, [1-9]\d* workflows, [1-9]\d* shared check workflows; 0 failures, 0 unchecked\.\nShared-check inventory passed\.$/m },
};
