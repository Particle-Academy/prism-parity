import { createHash } from 'node:crypto';

// One normalisation for both sides of a legacy baseline-vs-candidate
// comparison. A file session store's index sidecar (`*.index.json`) records
// the stat of the log it indexes: mtimeMs, ctimeMs, ino and dev. Those differ
// between any two runs on any filesystem, so they are replaced with a fixed
// marker. The sidecar's checksum covers those fields, so it is volatile too;
// it is replaced only after it is VERIFIED against the recorded fields, and a
// checksum that does not verify stays raw and shows up as a difference.
// Nothing else is touched: size, count, every other file and every recorded
// request are compared byte for byte.
export const VOLATILE_INDEX_FIELDS = Object.freeze(['mtimeMs', 'ctimeMs', 'ino', 'dev']);
const VOLATILE = '<volatile>';
const VERIFIED = '<volatile:verified>';
// The fields the store hashes, in the order it hashes them.
const CHECKSUMMED = Object.freeze(['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev', 'count']);

// The encoding each language's legacy runner uses for recorded file bytes.
const ENCODINGS = Object.freeze({ ts: 'base64', py: 'hex' });

export function normalizeLegacyReport(report, language) {
  const encoding = ENCODINGS[language];
  if (encoding === undefined) throw Error(`Unknown legacy report language: ${language}`);
  if (report === null || typeof report !== 'object' || report.files === undefined) return report;
  const files = {};
  for (const [name, data] of Object.entries(report.files)) files[name] = name.endsWith('.index.json') ? normalizeIndex(name, data, encoding) : data;
  return { ...report, files };
}

function normalizeIndex(name, data, encoding) {
  const index = JSON.parse(Buffer.from(data, encoding).toString('utf8'));
  if (index === null || typeof index !== 'object' || Array.isArray(index)) throw Error(`Index sidecar ${name} is not a JSON object`);
  const expected = createHash('sha256').update(JSON.stringify(Object.fromEntries(CHECKSUMMED.map(key => [key, index[key]])))).digest('hex');
  const stable = {};
  for (const [key, value] of Object.entries(index)) {
    if (VOLATILE_INDEX_FIELDS.includes(key)) stable[key] = VOLATILE;
    else if (key === 'checksum') stable[key] = value === expected ? VERIFIED : value;
    else stable[key] = value;
  }
  return Buffer.from(JSON.stringify(stable), 'utf8').toString(encoding);
}
