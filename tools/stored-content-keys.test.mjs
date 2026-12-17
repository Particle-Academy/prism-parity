// The stored-content key rule shared by particle-academy/prism, prism-ts and
// prism-py: one fixture, byte-identical in all four repositories, so the
// structural key set, the positions each language checks, and the vectors
// cannot drift apart. Each language's own suite asserts its code against its
// copy, and pins the copy by this sha256.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

const bytes = fs.readFileSync(new URL('./stored-content-keys/stored-content-keys.json', import.meta.url));
const SHA256 = '93945290ea2a19ccb8809354808a4e4608a9dee92f226dcb7d6e4ce17e104205';
const fixture = JSON.parse(bytes.toString('utf8'));

test('the fixture is the one pinned in every language', () => {
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), SHA256);
});

test('the fixture is ASCII, so no editor or encoder can rewrite a vector', () => {
  assert.ok([...bytes].every((byte) => byte < 0x80));
});

test('the structural set is spelled once, in order', () => {
  assert.deepEqual(fixture.structural, ['id', 'call_id', 'type', 'input', 'arguments', 'name', 'tool_use_id', 'content', 'output', 'role', 'cache_control']);
});

test('every language names the positions it checks', () => {
  assert.deepEqual(Object.keys(fixture.positions).sort(), ['php', 'py', 'ts']);
  for (const language of ['php', 'py', 'ts']) {
    for (const provider of ['anthropic', 'openai']) assert.ok(Array.isArray(fixture.positions[language][provider]) && fixture.positions[language][provider].length > 0);
  }
  assert.deepEqual(fixture.positions.ts, fixture.positions.py);
});

// An oracle that reads only the rule's words, not any language's code.
function refused(keys) {
  const seen = new Set();
  for (const key of keys) {
    if ([...key].some((char) => char.codePointAt(0) > 0x7f)) return true;
    const form = key.replace(/[A-Z]/g, (char) => char.toLowerCase());
    if (seen.has(form) || (fixture.structural.includes(form) && form !== key)) return true;
    seen.add(form);
  }
  return false;
}

test('every vector is what the rule says, both ways', () => {
  assert.ok(fixture.vectors.some((vector) => vector.refused) && fixture.vectors.some((vector) => !vector.refused));
  for (const vector of fixture.vectors) assert.equal(refused(vector.keys), vector.refused, vector.why);
});
