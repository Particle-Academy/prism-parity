import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// Checks the shared vectors as OUTPUT: what each request sends, never how the
// form is computed.
const vectors = JSON.parse(fs.readFileSync(new URL('./wire-id-vectors.json', import.meta.url), 'utf8'));
const corpus = JSON.parse(fs.readFileSync(new URL('../../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8'));
const sending = vectors.vectors.filter(entry => entry.expected.sent);

const sentIds = sent => sent.flatMap(message => message.role === 'assistant' ? message.tool_calls.flatMap(call => [call.id, ...(call.call_id ? [call.call_id] : [])]) : []);

test('the vectors carry the pinned rule text the thread-rows manifest carries', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../../suites/harness-thread-rows/manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.scope.includes(vectors.rule), 'one rule text for the harness and core');
});

test('no request sends a call id, item id or call id twice', () => {
  for (const vector of sending) {
    const ids = sentIds(vector.expected.sent);
    assert.equal(new Set(ids).size, ids.length, `${vector.id}: ${ids.join(', ')}`);
  }
});

test('each result is sent with the ids of its own call in the latest message with calls, and a first use keeps its id', () => {
  for (const vector of sending) {
    const seen = new Set();
    let calls = null;
    vector.messages.forEach((message, index) => {
      const sent = vector.expected.sent[index];
      if (message.role === 'assistant') {
        if (message.tool_calls.length === 0) return;
        message.tool_calls.forEach((call, position) => {
          if (!seen.has(call.id)) assert.equal(sent.tool_calls[position].id, call.id, `${vector.id}: a first use keeps its id`);
          seen.add(call.id);
        });
        calls = message.tool_calls.map((call, position) => ({ name: call.call_id ?? call.id, wire: sent.tool_calls[position] }));
        return;
      }
      assert.equal(sent.results.length, message.results.length, vector.id);
      const taken = new Map();
      sent.results.forEach((result, position) => {
        const named = message.results[position].id;
        assert.equal(result.content, message.results[position].content, `${vector.id}: result ${position} keeps its own content`);
        const own = calls.filter(call => call.name === named);
        if (own.length === 0) {
          assert.equal(result.id, named, `${vector.id}: a result naming no call is sent under its own id`);
          return;
        }
        const index = taken.get(named) ?? 0;
        taken.set(named, index + 1);
        assert.equal(result.id, own[index].wire.id, `${vector.id}: result ${position} pairs with its own call, in order`);
        assert.equal(result.call_id, own[index].wire.call_id, `${vector.id}: result ${position} carries its call's call id`);
      });
    });
  }
});

test('a replayed provider tool_use block is sent under its call\'s wire id, never an id an earlier message sent', () => {
  const withBlocks = sending.filter(vector => vector.messages.some(message => message.content_blocks));
  assert.ok(withBlocks.length > 0, 'a replayed-block vector exists');
  for (const vector of withBlocks) {
    const earlier = new Set();
    vector.messages.forEach((message, index) => {
      const sent = vector.expected.sent[index];
      if (message.role !== 'assistant') return;
      (message.content_blocks ?? []).forEach((block, position) => {
        const wire = sent.content_blocks[position].id;
        assert.ok(!earlier.has(wire), `${vector.id}: block ${position} reuses ${wire}`);
        assert.ok(sent.tool_calls.some(call => call.id === wire), `${vector.id}: block ${position} names a call the message sends`);
      });
      for (const call of sent.tool_calls) earlier.add(call.id);
    });
  }
});

test('a renamed id is in the wire alphabet and at most 64 characters', () => {
  for (const vector of sending) {
    const written = new Set(vector.messages.flatMap(message => message.role === 'assistant' ? message.tool_calls.flatMap(call => [call.id, call.call_id]) : []));
    for (const id of sentIds(vector.expected.sent).filter(entry => !written.has(entry))) {
      assert.match(id, /^[A-Za-z0-9_-]{1,64}$/, `${vector.id}: ${id}`);
    }
  }
});

test('ambiguous pairing and a late result are refused with duplicate_tool_call_id', () => {
  for (const id of ['fewer-results-than-calls', 'more-results-than-calls', 'late-result']) {
    assert.deepEqual(vectors.vectors.find(entry => entry.id === id).expected, { refused: 'duplicate_tool_call_id' }, id);
  }
  for (const id of ['no-results-yet', 'text-only-message-between', 'result-for-an-unseen-id']) {
    assert.ok(vectors.vectors.find(entry => entry.id === id).expected.sent, `${id} is sent`);
  }
});

test('a Mistral candidate is nine characters of [a-zA-Z0-9], and a collision moves to the next n', () => {
  for (const entry of vectors.mistral.candidates) assert.match(entry.candidate, /^[a-zA-Z0-9]{9}$/, `${entry.id} ${entry.n}`);
  const byKey = new Map(vectors.mistral.candidates.map(entry => [`${entry.id}\n${entry.n}`, entry.candidate]));
  assert.notEqual(byKey.get('c1\n1'), byKey.get('c1\n2'));
  const ids = vectors.mistral.bump.expected.sent[0].tool_calls.map(call => call.id);
  assert.equal(new Set(ids).size, ids.length, ids.join(', '));
  assert.equal(vectors.mistral.bump.messages[0].tool_calls[0].id, byKey.get('c1\n1'), 'the bump vector occupies c1\'s first candidate');
  assert.equal(ids[2], byKey.get('c1\n2'), 'so the repeat takes the second');
});

test('the vectors and the thread-rows corpus send the same wire ids for the same calls', () => {
  const pairs = { 'same-message-pair': 'thr-0070', 'moves-past-a-lookalike': 'thr-0071', 'sixty-four-characters': 'thr-0072', 'outside-the-alphabet': 'thr-0073', 'responses-item-and-call-id': 'thr-0074', 'shared-47-prefix': 'thr-0075' };
  for (const [vectorId, caseId] of Object.entries(pairs)) {
    const rows = JSON.parse(corpus.cases.find(entry => entry.id === caseId).rows.php);
    const fromRows = rows.filter(row => row.type === 'assistant').flatMap(row => row.tool_calls.flatMap(call => [call.id, ...(call.result_id && call.result_id !== call.id ? [call.result_id] : [])]));
    assert.deepEqual(sentIds(vectors.vectors.find(entry => entry.id === vectorId).expected.sent), fromRows, `${vectorId} / ${caseId}`);
  }
});

test('an approval request is stored under its call\'s original id and viewed under its wire id', () => {
  const stored = JSON.parse(corpus.cases.find(entry => entry.id === 'thr-0079').rows.php);
  const view = JSON.parse(corpus.cases.find(entry => entry.id === 'thr-0080').rows.php);
  assert.deepEqual(stored.approval_tool_call_ids, [stored.call_ids.at(-1)], 'stored: the request names the stored call');
  const step = view.filter(row => row.type === 'assistant').at(-1);
  assert.notEqual(step.tool_calls[0].id, stored.call_ids.at(-1), 'the view renames the reused call');
  assert.deepEqual(step.tool_approval_requests.map(request => request.tool_call_id), [step.tool_calls[0].id], 'view: the request names the call it sends');
});

test('Responses items: no call_id or item id is sent twice, and each output names one earlier call', () => {
  const sending = vectors.responses.vectors.filter(vector => vector.expected.items);
  assert.ok(sending.length >= 4, 'the Responses vectors that are sent');
  for (const vector of sending) {
    const { items } = vector.expected;
    assert.equal(items.length, vector.items.length, `${vector.id}: every item is sent`);
    const callIds = [];
    const itemIds = [];
    const answered = new Set();
    items.forEach((item, index) => {
      const before = vector.items[index];
      if (item.type === 'function_call') {
        callIds.push(item.call_id);
        if (item.id !== undefined && item.id !== item.call_id) itemIds.push(item.id);
        if (before.id !== undefined && before.id === before.call_id) assert.equal(item.id, item.call_id, `${vector.id}: item ${index} kept its item id equal to its call_id`);
        assert.equal(item.arguments, before.arguments, `${vector.id}: item ${index} keeps its arguments`);
      } else if (item.type === 'function_call_output') {
        assert.ok(callIds.includes(item.call_id), `${vector.id}: output ${index} names a call sent before it`);
        assert.ok(!answered.has(item.call_id), `${vector.id}: output ${index} answers a call already answered`);
        answered.add(item.call_id);
        assert.equal(item.output, before.output, `${vector.id}: output ${index} keeps its own output`);
      } else {
        assert.deepEqual(item, before, `${vector.id}: item ${index} is not a call and is sent unchanged`);
      }
    });
    assert.equal(new Set(callIds).size, callIds.length, `${vector.id}: call ids ${callIds.join(', ')}`);
    assert.equal(new Set([...itemIds, ...callIds]).size, itemIds.length + callIds.length, `${vector.id}: item ids collide with call ids`);
  }
});

test('Responses items: only an output ends a turn, and a late output is refused', () => {
  const byId = Object.fromEntries(vectors.responses.vectors.map(vector => [vector.id, vector]));
  const pairs = vector => vector.expected.items.filter(item => item.type === 'function_call_output').map(item => item.output + '=' + item.call_id);
  assert.deepEqual(pairs(byId['responses-message-between-calls']), pairs(byId['responses-calls-back-to-back']), 'a message between calls pairs as back to back');
  assert.ok(byId['responses-message-between-calls'].items.some(item => item.type === 'message'), 'the vector holds a message between its calls');
  assert.deepEqual(byId['responses-output-ends-the-turn'].expected, { refused: 'duplicate_tool_call_id' });
});

test('a Responses request core builds sends each turn as role and content, one item per message, text kept', () => {
  for (const vector of vectors.responses.built.vectors) {
    const { items } = vector.expected;
    assert.equal(items.length, vector.messages.length, vector.id);
    items.forEach((item, index) => {
      const message = vector.messages[index];
      assert.equal(item.role, message.role, `${vector.id}: item ${index} role`);
      assert.deepEqual(item.content.map(part => part.text), [message.content], `${vector.id}: item ${index} keeps its text`);
      assert.equal(item.content[0].type, message.role === 'assistant' ? 'output_text' : 'input_text', `${vector.id}: item ${index} part type`);
    });
    assert.ok(!Object.hasOwn(items.find(item => item.role === 'assistant'), 'type'), `${vector.id}: a built assistant turn carries no type key`);
  }
});
