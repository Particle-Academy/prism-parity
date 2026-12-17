import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// Checks the shared vectors as OUTPUT: what each request sends, never how the
// form is computed.
const vectors = JSON.parse(fs.readFileSync(new URL('./wire-id-vectors.json', import.meta.url), 'utf8'));
const corpus = JSON.parse(fs.readFileSync(new URL('../../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8'));

const sentIds = sent => sent.flatMap(message => message.role === 'assistant' ? message.tool_calls.flatMap(call => [call.id, ...(call.call_id ? [call.call_id] : [])]) : []);

test('the vectors carry the pinned rule text the thread-rows manifest carries', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../../suites/harness-thread-rows/manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.scope.includes(vectors.rule), 'one rule text for the harness and core');
});

test('no request sends a call id, item id or call id twice', () => {
  for (const vector of vectors.vectors.filter(entry => entry.expected.sent)) {
    const ids = sentIds(vector.expected.sent);
    assert.equal(new Set(ids).size, ids.length, `${vector.id}: ${ids.join(', ')}`);
  }
});

test('each result is sent with its own call\'s ids, and the first use of an id is sent as written', () => {
  for (const vector of vectors.vectors.filter(entry => entry.expected.sent)) {
    const seen = new Set();
    vector.messages.forEach((message, index) => {
      const sent = vector.expected.sent[index];
      if (message.role === 'assistant') {
        message.tool_calls.forEach((call, position) => {
          if (!seen.has(call.id)) assert.equal(sent.tool_calls[position].id, call.id, `${vector.id}: a first use keeps its id`);
          seen.add(call.id);
        });
        return;
      }
      const step = vector.expected.sent[index - 1].tool_calls;
      // The vectors list each message's results in its calls' order, so the
      // n-th result is the n-th call's own.
      assert.equal(sent.results.length, step.length, vector.id);
      sent.results.forEach((result, position) => {
        assert.equal(result.id, step[position].id, `${vector.id}: result ${position} pairs with its own call`);
        assert.equal(result.content, message.results[position].content, `${vector.id}: result ${position} keeps its own content`);
      });
    });
  }
});

test('a renamed id is in the wire alphabet and at most 64 characters', () => {
  for (const vector of vectors.vectors.filter(entry => entry.expected.sent)) {
    const written = new Set(vector.messages.flatMap(message => message.role === 'assistant' ? message.tool_calls.flatMap(call => [call.id, call.call_id]) : []));
    for (const id of sentIds(vector.expected.sent).filter(entry => !written.has(entry))) {
      assert.match(id, /^[A-Za-z0-9_-]{1,64}$/, `${vector.id}: ${id}`);
    }
  }
});

test('ambiguous pairing is refused with duplicate_tool_call_id', () => {
  for (const id of ['fewer-results-than-calls', 'more-results-than-calls']) {
    assert.deepEqual(vectors.vectors.find(entry => entry.id === id).expected, { refused: 'duplicate_tool_call_id' }, id);
  }
});

test('the vectors and the thread-rows corpus send the same wire ids for the same calls', () => {
  const pairs = { 'same-message-pair': 'thr-0070', 'moves-past-a-lookalike': 'thr-0071', 'sixty-four-characters': 'thr-0072', 'outside-the-alphabet': 'thr-0073', 'responses-item-and-call-id': 'thr-0074', 'shared-47-prefix': 'thr-0075' };
  for (const [vectorId, caseId] of Object.entries(pairs)) {
    const rows = JSON.parse(corpus.cases.find(entry => entry.id === caseId).rows.php);
    const fromRows = rows.filter(row => row.type === 'assistant').flatMap(row => row.tool_calls.flatMap(call => [call.id, ...(call.result_id && call.result_id !== call.id ? [call.result_id] : [])]));
    assert.deepEqual(sentIds(vectors.vectors.find(entry => entry.id === vectorId).expected.sent), fromRows, `${vectorId} / ${caseId}`);
  }
});
