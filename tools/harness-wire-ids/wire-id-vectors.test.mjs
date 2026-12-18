import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// Checks the shared vectors as OUTPUT: what each request sends, never how the
// form is computed.
const vectors = JSON.parse(fs.readFileSync(new URL('./wire-id-vectors.json', import.meta.url), 'utf8'));
const corpus = JSON.parse(fs.readFileSync(new URL('../../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8'));
const sending = vectors.vectors.filter(entry => entry.expected.sent);

const sentIds = sent => sent.flatMap(message => message.role === 'assistant' ? message.tool_calls.flatMap(call => [call.id, ...(call.call_id ? [call.call_id] : [])]) : []);

// A step's results in call order, as the notes state it. A step whose call ids
// are all different is never reordered. Results and calls are grouped by id and,
// where the id repeats, by the result's stored tool name; within a group results
// fill the calls in row order. A result is unplaceable when its id repeats and it
// has no name, when its id has no call, or when its group holds more results than
// calls; then the whole step keeps its stored order. The sort is stable, and
// arguments never place a result.
const inCallOrder = (results, calls, keyOf, nameOf, resultKeyOf = result => result.id) => {
  const keys = calls.map(keyOf);
  if (new Set(keys).size === keys.length) return results.slice();
  const filled = new Map();
  const placed = [];
  for (const [position, result] of results.entries()) {
    const key = resultKeyOf(result);
    const same = calls.flatMap((call, index) => (keyOf(call) === key ? [index] : []));
    if (same.length === 0) return results.slice();
    let group = same;
    let groupKey = JSON.stringify([key]);
    if (same.length > 1) {
      if (typeof result.name !== 'string') return results.slice();
      group = same.filter(index => nameOf(calls[index]) === result.name);
      groupKey = JSON.stringify([key, result.name]);
    }
    const used = filled.get(groupKey) ?? 0;
    if (used >= group.length) return results.slice();
    filled.set(groupKey, used + 1);
    placed.push({ result, index: group[used], position });
  }
  return placed.sort((a, b) => a.index - b.index || a.position - b.position).map(entry => entry.result);
};

// A step is one assistant message with calls and every tool-result message that
// answers it (each up to the next assistant message with calls). Its results are
// placed together, across all of those messages, then given back to the messages
// in the places they held: each message keeps its number of results.
const placeSteps = (messages, callsAt, keyOf, nameOf, resultKeyOf = result => result.id) => {
  const byMessage = new Map();
  let step = { calls: [], indexes: [] };
  const steps = [step];
  messages.forEach((message, index) => {
    if (message.role === 'assistant') {
      const calls = callsAt(message, index);
      if (calls.length > 0) {
        step = { calls, indexes: [] };
        steps.push(step);
      }
    } else if (message.role === 'tool_results') {
      step.indexes.push(index);
    }
  });
  for (const entry of steps) {
    const ordered = inCallOrder(entry.indexes.flatMap(index => messages[index].results), entry.calls, keyOf, nameOf, resultKeyOf);
    entry.taken = new Map();
    let at = 0;
    for (const index of entry.indexes) {
      const count = messages[index].results.length;
      byMessage.set(index, { step: entry, results: ordered.slice(at, at + count) });
      at += count;
    }
  }
  return byMessage;
};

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
    const placed = placeSteps(vector.messages, (message, index) => message.tool_calls.map((call, position) => ({ name: call.call_id ?? call.id, tool: call.name, wire: vector.expected.sent[index].tool_calls[position] })), call => call.name, call => call.tool);
    vector.messages.forEach((message, index) => {
      const sent = vector.expected.sent[index];
      if (message.role === 'assistant') {
        message.tool_calls.forEach((call, position) => {
          if (!seen.has(call.id)) assert.equal(sent.tool_calls[position].id, call.id, `${vector.id}: a first use keeps its id`);
          seen.add(call.id);
        });
        return;
      }
      assert.equal(sent.results.length, message.results.length, vector.id);
      const { step: { calls, taken }, results: ordered } = placed.get(index);
      sent.results.forEach((result, position) => {
        const named = ordered[position].id;
        assert.equal(result.content, ordered[position].content, `${vector.id}: result ${position} keeps its own content, in call order`);
        const own = calls.filter(call => call.name === named);
        if (own.length === 0) {
          assert.equal(result.id, named, `${vector.id}: a result naming no call is sent under its own id`);
          return;
        }
        const index = taken.get(named) ?? 0;
        taken.set(named, index + 1);
        if (ordered[position].name !== undefined) assert.equal(ordered[position].name, own[index].tool, `${vector.id}: result ${position} names the tool of the call it pairs with`);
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
  for (const id of ['fewer-results-than-calls', 'more-results-than-calls', 'late-result', 'results-stored-out-of-call-order-same-name', 'results-arguments-match-no-call']) {
    assert.deepEqual(vectors.vectors.find(entry => entry.id === id).expected, { refused: 'duplicate_tool_call_id' }, id);
  }
  for (const id of ['no-results-yet', 'text-only-message-between', 'result-for-an-unseen-id', 'results-stored-out-of-call-order-named', 'results-distinct-ids-keep-stored-order', 'results-mixed-step-placed-in-call-order', 'results-shared-name-fill-in-row-order']) {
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

// The core section: the request body core builds, stored provider items replayed.
const core = vectors.core.vectors;
const coreSent = core.filter(vector => !vector.expected.refused);

// The calls a message answers for, in message order: its tool calls, then each
// stored item or block that holds no call of the message. A call is keyed as its
// results name it: by call_id on Responses, by id elsewhere. A stored block goes
// with its call by id and is sent as stored; one sharing a call's id with another
// tool name or other arguments is refused, so only a refused vector carries one.
const sameArguments = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Unusable arguments (a string that is not a JSON object) go out empty.
const wireArguments = value => (typeof value === 'string' ? {} : value);
const callsOf = (vector, message) => {
  const responses = vector.provider === 'openai-responses';
  const calls = message.tool_calls.map(call => {
    const block = (message.content_blocks ?? []).find(entry => entry.type === 'tool_use' && entry.id === call.id && sameArguments(entry.input, call.arguments));
    return { key: responses ? (call.call_id ?? call.id) : call.id, call_id: call.call_id, id: call.id, name: call.name, sent_name: block?.name ?? call.name, arguments: wireArguments(call.arguments) };
  });
  for (const item of message.output_items ?? []) {
    if (item.type === 'function_call' && !message.tool_calls.some(call => call.call_id === item.call_id)) calls.push({ key: item.call_id, call_id: item.call_id, id: item.id, name: item.name, sent_name: item.name, arguments: JSON.parse(item.arguments) });
  }
  for (const block of message.content_blocks ?? []) {
    if (block.type === 'tool_use' && !message.tool_calls.some(call => call.id === block.id && sameArguments(call.arguments, block.input))) calls.push({ key: block.id, id: block.id, name: block.name, sent_name: block.name, arguments: block.input });
  }
  return calls;
};
const resultKey = (vector, result) => (vector.provider === 'openai-responses' ? (result.call_id ?? result.id) : result.id);
// Arguments absent, or {}, make no claim.
const claimsArguments = result => Object.hasOwn(result, 'arguments') && !(typeof result.arguments === 'object' && result.arguments !== null && !Array.isArray(result.arguments) && Object.keys(result.arguments).length === 0);

const sentCalls = vector => vector.provider === 'anthropic'
  ? vector.expected.messages.filter(m => m.role === 'assistant').flatMap(m => m.content.filter(block => block.type === 'tool_use').map(block => ({ id: block.id, wire: block.id, name: block.name, arguments: block.input })))
  : vector.expected.items.filter(item => item.type === 'function_call').map(item => ({ id: item.id, call_id: item.call_id, wire: item.call_id, name: item.name, arguments: JSON.parse(item.arguments) }));

const sentResults = vector => vector.provider === 'anthropic'
  ? vector.expected.messages.filter(m => m.role === 'user' && Array.isArray(m.content)).flatMap(m => m.content.filter(block => block.type === 'tool_result').map(block => ({ wire: block.tool_use_id, content: block.content })))
  : vector.expected.items.filter(item => item.type === 'function_call_output').map(item => ({ wire: item.call_id, content: item.output }));

test('core: every vector names its provider and carries the body of that provider or a refusal', () => {
  assert.ok(core.length >= 13, 'the core vectors');
  for (const vector of core) {
    assert.ok(['openai-responses', 'openai-chat', 'mistral', 'anthropic'].includes(vector.provider), vector.id);
    const keys = Object.keys(vector.expected);
    assert.equal(keys.length, 1, vector.id);
    const body = { 'openai-responses': 'items', anthropic: 'messages' }[vector.provider];
    assert.ok(keys[0] === 'refused' || keys[0] === body, `${vector.id}: ${keys[0]}`);
  }
});

test('core: no request sends a call id, item id, tool_use id or server_tool_use id twice', () => {
  for (const vector of coreSent) {
    if (vector.provider === 'anthropic') {
      const blocks = vector.expected.messages.filter(m => m.role === 'assistant').flatMap(m => m.content);
      const ids = blocks.filter(block => block.type === 'tool_use' || block.type === 'server_tool_use').map(block => block.id);
      assert.equal(new Set(ids).size, ids.length, `${vector.id}: ${ids.join(', ')}`);
    } else {
      const calls = vector.expected.items.filter(item => item.type === 'function_call');
      const callIds = calls.map(item => item.call_id);
      const itemIds = calls.filter(item => item.id !== item.call_id).map(item => item.id);
      assert.equal(new Set([...callIds, ...itemIds]).size, callIds.length + itemIds.length, `${vector.id}: ${[...callIds, ...itemIds].join(', ')}`);
    }
  }
});

test('core: every call is sent, stored or appended, and none is dropped', () => {
  for (const vector of coreSent) {
    const expected = vector.messages.filter(m => m.role === 'assistant').flatMap(m => callsOf(vector, m));
    const sent = sentCalls(vector);
    assert.equal(sent.length, expected.length, `${vector.id}: calls sent`);
    for (const call of expected) assert.ok(sent.some(entry => entry.name === call.sent_name && JSON.stringify(entry.arguments) === JSON.stringify(call.arguments)), `${vector.id}: ${call.sent_name} ${JSON.stringify(call.arguments)} is sent`);
  }
});

test('core: same-id results go with their calls in message order, each under the wire id of the call it answers', () => {
  for (const vector of coreSent) {
    const sent = sentCalls(vector);
    const results = sentResults(vector);
    let position = 0;
    const placed = placeSteps(vector.messages, message => callsOf(vector, message), call => call.key, call => call.name, entry => resultKey(vector, entry));
    for (const [index, message] of vector.messages.entries()) {
      if (message.role !== 'tool_results') continue;
      const { step: { calls, taken }, results: ordered } = placed.get(index);
      for (const result of ordered) {
        const wire = results[position++];
        assert.ok(wire, `${vector.id}: result ${position - 1} is sent`);
        assert.equal(wire.content, result.content, `${vector.id}: result ${position - 1} keeps its content`);
        const key = resultKey(vector, result);
        const named = calls.filter(call => call.key === key);
        if (named.length === 0) {
          assert.equal(wire.wire, result.call_id ?? result.id, `${vector.id}: a result naming no call is sent under its call_id, else its own id`);
          continue;
        }
        const index = taken.get(key) ?? 0;
        taken.set(key, index + 1);
        const answered = sent.find(entry => entry.wire === wire.wire);
        assert.ok(answered, `${vector.id}: result ${position - 1} names a call the request sends`);
        assert.deepEqual(answered.arguments, named[index].arguments, `${vector.id}: result ${position - 1} goes with the call it answers in message order`);
      }
    }
    assert.equal(position, results.length, `${vector.id}: every result sent is a result of the messages`);
  }
});

test('core: a stored item keeps the id the provider gave it on first use, and an appended call is the one renamed', () => {
  const ids = ['core-stored-item-keeps-its-id-appended-call-first', 'core-stored-item-keeps-its-id-stored-call-first', 'core-call-missing-from-stored-items-is-sent'];
  for (const id of ids) {
    const vector = core.find(entry => entry.id === id);
    const message = vector.messages.find(m => m.output_items);
    const sent = vector.expected.items.filter(item => item.type === 'function_call');
    for (const item of message.output_items) assert.deepEqual(sent.find(entry => entry.id === item.id), item, `${id}: the stored item is sent as stored`);
    const storedIds = new Set(message.output_items.map(item => item.id));
    for (const call of message.tool_calls.filter(entry => storedIds.has(entry.call_id))) {
      const appended = sent.find(entry => entry.id === call.id);
      assert.ok(appended, `${id}: the appended call is sent`);
      assert.notEqual(appended.call_id, call.call_id, `${id}: the appended call is renamed`);
      assert.match(appended.call_id, /^[A-Za-z0-9_-]{1,64}$/, id);
    }
  }
});

test('core: a stored item or block holding no call, repeated, is renamed and sent', () => {
  for (const id of ['core-stored-item-without-call-repeated', 'core-anthropic-stored-block-without-call-repeated']) {
    const vector = core.find(entry => entry.id === id);
    assert.ok(vector.expected.items ?? vector.expected.messages, `${id} is sent`);
    assert.ok(vector.messages.filter(m => m.role === 'assistant').every(m => m.tool_calls.length === 0), `${id}: its messages hold no call`);
  }
});

test('core: a server_tool_use id joins the ids in use, and its result block names it', () => {
  const vectorsWithServer = coreSent.filter(vector => vector.provider === 'anthropic' && vector.messages.some(m => (m.content_blocks ?? []).some(block => block.type === 'server_tool_use')));
  assert.ok(vectorsWithServer.length >= 2, 'the server tool vectors');
  for (const vector of vectorsWithServer) {
    for (const message of vector.expected.messages.filter(m => m.role === 'assistant')) {
      const serverIds = message.content.filter(block => block.type === 'server_tool_use').map(block => block.id);
      for (const block of message.content.filter(entry => entry.type === 'web_search_tool_result')) assert.ok(serverIds.includes(block.tool_use_id), `${vector.id}: ${block.tool_use_id}`);
    }
  }
});

test('core: an item id equal to its call_id stays equal', () => {
  for (const vector of coreSent.filter(entry => entry.provider === 'openai-responses')) {
    for (const call of vector.messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls).filter(entry => entry.id === entry.call_id)) {
      const sent = vector.expected.items.find(item => item.type === 'function_call' && item.name === call.name && JSON.stringify(JSON.parse(item.arguments)) === JSON.stringify(call.arguments));
      assert.equal(sent.id, sent.call_id, `${vector.id}: ${call.id}`);
    }
  }
});

test('core: the refused vectors, and the code each is refused with', () => {
  const emptyId = ['openai-responses', 'openai-chat', 'mistral', 'anthropic'].flatMap(provider => ['once', 'repeated'].map(shape => [`core-empty-id-${shape}-${provider}`, 'invalid_tool_call_id']));
  assert.deepEqual(core.filter(vector => vector.expected.refused).map(vector => [vector.id, vector.expected.refused]).sort(), [
    ['core-result-names-call-under-other-call-id', 'unresolved_tool_result'],
    ['core-same-id-results-contradict-their-calls', 'duplicate_tool_call_id'],
    ['core-results-stored-out-of-call-order-same-name', 'duplicate_tool_call_id'],
    ['core-results-arguments-match-no-call', 'duplicate_tool_call_id'],
    ['core-anthropic-result-block-of-other-kind', 'duplicate_tool_call_id'],
    ['core-anthropic-stored-tool-use-without-id', 'invalid_tool_call_id'],
    ['core-anthropic-stored-tool-result-without-id', 'invalid_tool_call_id'],
    ['core-anthropic-unusable-arguments-unanswered', 'malformed_tool_call_arguments'],
    ['core-responses-unusable-arguments-unanswered', 'malformed_tool_call_arguments'],
    ['core-anthropic-unusable-arguments-claimed-same-name-other-arguments', 'malformed_tool_call_arguments'],
    ['core-responses-unusable-arguments-claimed-same-name-other-arguments', 'malformed_tool_call_arguments'],
    ['core-anthropic-unusable-arguments-claimed-other-name', 'malformed_tool_call_arguments'],
    ['core-responses-unusable-arguments-claimed-other-name', 'malformed_tool_call_arguments'],
    ['core-anthropic-unusable-arguments-claimed-same-name-other-unreadable-text', 'malformed_tool_call_arguments'],
    ['core-responses-unusable-arguments-claimed-same-name-other-unreadable-text', 'malformed_tool_call_arguments'],
    ['core-anthropic-stored-block-holding-no-call-takes-no-result', 'duplicate_tool_call_id'],
    ['core-repeated-id-across-steps-contradiction-anthropic', 'duplicate_tool_call_id'],
    ['core-repeated-id-across-steps-contradiction-openai-chat', 'duplicate_tool_call_id'],
    ['core-stored-block-without-call-repeats-id-contradiction-later-step', 'duplicate_tool_call_id'],
    ['core-stored-block-without-call-repeats-id-contradiction-own-step', 'duplicate_tool_call_id'],
    ['core-stored-item-without-call-repeats-call-id-contradiction', 'duplicate_tool_call_id'],
    ['core-order-numeric-stored-id-before-contradiction', 'invalid_tool_call_id'],
    ['core-order-empty-stored-id-before-contradiction', 'invalid_tool_call_id'],
    ['core-order-contradiction-before-unanswered-stored-id-outside-alphabet', 'duplicate_tool_call_id'],
    ['core-order-contradiction-before-unanswered-stored-block-without-name', 'duplicate_tool_call_id'],
    ['core-order-stored-block-role-key-before-contradiction', 'unreplayable_stored_content'],
    ['core-order-stored-block-role-key-before-stored-contradiction', 'unreplayable_stored_content'],
    ['core-order-stored-contradiction-before-unanswered-stored-id-outside-alphabet', 'duplicate_tool_call_id'],
    ['core-order-numeric-stored-call-id-before-contradiction', 'invalid_tool_call_id'],
    ['core-order-contradiction-before-unanswered-stored-call-id-outside-alphabet', 'duplicate_tool_call_id'],
    ['core-order-contradiction-before-unanswered-duplicate-stored-items', 'duplicate_tool_call_id'],
    ['core-order-numeric-stored-id-before-stored-contradiction', 'invalid_tool_call_id'],
    ['core-order-empty-stored-id-before-stored-contradiction', 'invalid_tool_call_id'],
    ['core-responses-call-id-falls-back-to-id-contradiction', 'duplicate_tool_call_id'],
    ['core-responses-call-id-falls-back-to-id-contradiction-reversed', 'duplicate_tool_call_id'],
    ['core-responses-stored-item-without-call-id', 'invalid_tool_call_id'],
    ['core-responses-held-stored-item-without-call-id', 'invalid_tool_call_id'],
    ['core-anthropic-stored-block-other-name', 'unreplayable_stored_content'],
    ['core-responses-stored-item-other-name', 'unreplayable_stored_content'],
    ['core-anthropic-stored-block-other-arguments', 'duplicate_tool_call_id'],
    ['core-responses-stored-item-other-arguments', 'duplicate_tool_call_id'],
    ['core-anthropic-stored-block-other-name-and-arguments', 'unreplayable_stored_content'],
    ['core-responses-stored-item-other-name-and-arguments', 'unreplayable_stored_content'],
    ...emptyId,
  ].sort());
});

test('core: an empty id is no id, refused with invalid_tool_call_id on every provider, once or repeated', () => {
  for (const provider of ['openai-responses', 'openai-chat', 'mistral', 'anthropic']) {
    for (const shape of ['once', 'repeated']) {
      const vector = core.find(entry => entry.id === `core-empty-id-${shape}-${provider}`);
      assert.ok(vector, `${provider} ${shape}`);
      assert.equal(vector.provider, provider);
      const calls = vector.messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls);
      assert.equal(calls.length, shape === 'once' ? 1 : 2, `${vector.id}: calls`);
      assert.ok(calls.every(call => call.id === ''), `${vector.id}: every call is under the empty id`);
      assert.ok(vector.messages.filter(m => m.role === 'tool_results').flatMap(m => m.results).every(result => result.id === ''), `${vector.id}: every result names the empty id`);
      assert.deepEqual(vector.expected, { refused: 'invalid_tool_call_id' });
    }
  }
});

// Pairing is by message order alone: a sent vector's results each carry the
// arguments of the call they pair with in that order, and the refused one has a
// result whose arguments contradict it. A result with no arguments claims
// nothing, so it contradicts nothing.
const contradictions = vector => {
  let found = 0;
  const placed = placeSteps(vector.messages, message => callsOf(vector, message), call => call.key, call => call.name, entry => resultKey(vector, entry));
  for (const [messageIndex, message] of vector.messages.entries()) {
    if (message.role === 'tool_results') {
      const { step: { calls }, results: ordered } = placed.get(messageIndex);
      const taken = placed.get(messageIndex).step.contradictionTaken ??= new Map();
      for (const result of ordered) {
        const key = resultKey(vector, result);
        const named = calls.filter(call => call.key === key);
        if (named.length === 0) continue;
        const index = taken.get(key) ?? 0;
        taken.set(key, index + 1);
        if (claimsArguments(result) && JSON.stringify(result.arguments) !== JSON.stringify(named[index].arguments)) found += 1;
        if (Object.hasOwn(result, 'name') && result.name !== named[index].name) found += 1;
      }
    }
  }
  return found;
};

test('core: same-id results pair in message order only; arguments that contradict that pairing are refused, never followed', () => {
  for (const vector of coreSent) assert.equal(contradictions(vector), 0, `${vector.id}: every result carries the arguments of the call it pairs with in order`);
  const refused = core.find(vector => vector.id === 'core-same-id-results-contradict-their-calls');
  assert.ok(contradictions(refused) > 0, 'the refused vector has results whose arguments name the other call');
  assert.deepEqual(refused.expected, { refused: 'duplicate_tool_call_id' });
  const bare = core.find(vector => vector.id === 'core-same-id-results-without-arguments');
  const results = bare.messages.filter(m => m.role === 'tool_results').flatMap(m => m.results);
  assert.ok(results.length >= 2 && results.every(result => !Object.hasOwn(result, 'arguments')), 'the bare vector\'s results carry no arguments key');
  assert.ok(bare.expected.messages, 'same-id results with no arguments are sent');
});

test('a step\'s results are put in call order by tool name where the name decides, in the harness and core forms alike', () => {
  const harness = id => vectors.vectors.find(vector => vector.id === id);
  const coreForm = id => core.find(vector => vector.id === `core-${id}`);
  const named = 'results-stored-out-of-call-order-named';
  const sameName = 'results-stored-out-of-call-order-same-name';
  for (const vector of [harness(named), coreForm(named)]) {
    const calls = vector.messages.find(m => m.role === 'assistant' && m.tool_calls.length > 0).tool_calls;
    const stored = vector.messages.find(m => m.role === 'tool_results').results;
    assert.equal(new Set(calls.map(call => call.id)).size, 1, `${vector.id}: the calls share one id`);
    assert.equal(new Set(calls.map(call => call.name)).size, calls.length, `${vector.id}: the calls have different names`);
    assert.notDeepEqual(stored.map(result => result.name), calls.map(call => call.name), `${vector.id}: the results are stored out of call order`);
  }
  const harnessSent = harness(named).expected.sent;
  const coreSentBody = coreForm(named).expected.messages;
  const harnessPairs = harnessSent.find(m => m.role === 'tool_results').results.map(result => [result.id, result.content]);
  const corePairs = coreSentBody.filter(m => m.role === 'user' && Array.isArray(m.content)).flatMap(m => m.content.filter(block => block.type === 'tool_result').map(block => [block.tool_use_id, block.content]));
  assert.deepEqual(harnessPairs, [['c1', 'ok gated'], ['c1_1', 'ok plain']], 'harness: each result under its own call\'s wire id, in call order');
  assert.deepEqual(corePairs, harnessPairs, 'core sends what the harness view sends');
  for (const vector of [harness(sameName), coreForm(sameName)]) {
    const calls = vector.messages.find(m => m.role === 'assistant' && m.tool_calls.length > 0).tool_calls;
    assert.equal(new Set(calls.map(call => call.name)).size, 1, `${vector.id}: the calls share one name, so the name cannot decide`);
    assert.deepEqual(vector.expected, { refused: 'duplicate_tool_call_id' }, vector.id);
  }
  assert.ok(contradictions(coreForm(sameName)) > 0, 'in stored order the results contradict their calls');
});

test('results are placed by id and stored name, filling each group in row order; one unplaceable result keeps the whole step in row order', () => {
  const both = id => [vectors.vectors.find(vector => vector.id === id), core.find(vector => vector.id === `core-${id}`)];
  const stepOf = vector => ({
    calls: vector.messages.find(m => m.role === 'assistant' && m.tool_calls.length > 0).tool_calls,
    stored: vector.messages.flatMap(m => (m.role === 'tool_results' ? m.results : [])),
  });
  const sentPairsOf = vector => (vector.expected.sent
    ? vector.expected.sent.filter(m => m.role === 'tool_results').flatMap(m => m.results.map(result => [result.id, result.content]))
    : vector.expected.messages.filter(m => m.role === 'user' && Array.isArray(m.content)).flatMap(m => m.content.filter(block => block.type === 'tool_result').map(block => [block.tool_use_id, block.content])));
  // An earlier reading, kept here only to show the vectors tell it apart: a step
  // freezes in row order as soon as a repeated id's name is shared by two calls.
  const sharedNameFreezes = (results, calls) => {
    const ids = calls.map(call => call.id);
    if (new Set(ids).size === ids.length) return results.slice();
    const taken = new Set();
    const placed = [];
    for (const [position, result] of results.entries()) {
      const same = calls.flatMap((call, index) => (call.id === result.id ? [index] : []));
      let index;
      if (same.length === 1) [index] = same;
      else {
        const byName = same.filter(candidate => calls[candidate].name === result.name);
        if (byName.length !== 1) return results.slice();
        [index] = byName;
      }
      if (taken.has(index)) return results.slice();
      taken.add(index);
      placed.push({ result, index, position });
    }
    return placed.sort((a, b) => a.index - b.index || a.position - b.position).map(entry => entry.result);
  };
  const contradicts = (results, calls) => {
    const taken = new Map();
    return results.some(result => {
      const same = calls.filter(call => call.id === result.id);
      const index = taken.get(result.id) ?? 0;
      taken.set(result.id, index + 1);
      const call = same[index];
      return call !== undefined && ((result.name !== undefined && result.name !== call.name) || (claimsArguments(result) && JSON.stringify(result.arguments) !== JSON.stringify(call.arguments)));
    });
  };
  const place = (stored, calls) => inCallOrder(stored, calls, call => call.id, call => call.name);

  for (const vector of both('results-shared-name-fill-in-row-order')) {
    const { calls, stored } = stepOf(vector);
    assert.ok(calls.filter(call => call.name === 'free').length === 2, `${vector.id}: two calls share the name free`);
    assert.deepEqual(place(stored, calls).map(result => result.name), calls.map(call => call.name), `${vector.id}: placed into call order`);
    assert.ok(!contradicts(place(stored, calls), calls), `${vector.id}: placed, nothing contradicts`);
    assert.ok(contradicts(sharedNameFreezes(stored, calls), calls), `${vector.id}: freezing on a shared name would refuse it`);
    assert.deepEqual(sentPairsOf(vector), [['b', 'ok 1'], ['b_1', 'denied'], ['b_2', 'ok 2']], `${vector.id}: each result under its own call`);
  }

  for (const vector of both('results-mixed-step-placed-in-call-order')) {
    const { calls, stored } = stepOf(vector);
    assert.deepEqual(place(stored, calls).map(result => result.content), ['ok gated', 'ok plain', 'ok c', 'ok d'], `${vector.id}: every result placed, so the step takes call order`);
    assert.ok(contradicts(sharedNameFreezes(stored, calls), calls), `${vector.id}: freezing on a shared name would refuse it`);
    assert.deepEqual(sentPairsOf(vector), [['c1', 'ok gated'], ['c1_1', 'ok plain'], ['c2', 'ok c'], ['c2_1', 'ok d']], `${vector.id}: sent in call order`);
  }

  for (const id of ['results-arguments-match-no-call', 'results-stored-out-of-call-order-same-name']) {
    for (const vector of both(id)) {
      const { calls, stored } = stepOf(vector);
      assert.deepEqual(place(stored, calls), stored, `${vector.id}: one (id, name) group fills in row order, which is the stored order`);
      assert.ok(contradicts(place(stored, calls), calls), `${vector.id}: in that order a result contradicts its call`);
      assert.deepEqual(vector.expected, { refused: 'duplicate_tool_call_id' }, `${vector.id}: refused`);
    }
  }

  for (const vector of both('results-distinct-ids-keep-stored-order')) {
    const { calls, stored } = stepOf(vector);
    assert.equal(new Set(calls.map(call => call.id)).size, calls.length, `${vector.id}: the call ids are all different`);
    assert.notDeepEqual(stored.map(result => result.id), calls.map(call => call.id), `${vector.id}: the results are stored out of call order`);
    assert.deepEqual(sentPairsOf(vector), stored.map(result => [result.id, result.content]), `${vector.id}: never reordered, sent in stored order`);
  }

  for (const vector of both('results-stored-out-of-call-order-named')) {
    const { calls, stored } = stepOf(vector);
    assert.deepEqual(place(stored, calls).map(result => result.name), calls.map(call => call.name), `${vector.id}: placed into call order`);
  }

  // The unplaceable cases, against the placement itself.
  const calls = [{ id: 'c1', name: 'a' }, { id: 'c1', name: 'b' }, { id: 'c2', name: 'c' }];
  const rows = [{ id: 'c2', name: 'c' }, { id: 'c1', name: 'b' }, { id: 'c1', name: 'a' }];
  assert.deepEqual(place(rows, calls).map(row => row.name), ['a', 'b', 'c'], 'all placeable: call order');
  for (const [why, broken] of [
    ['no name where the id repeats', [{ id: 'c2', name: 'c' }, { id: 'c1' }, { id: 'c1', name: 'a' }]],
    ['an id with no call in the step', [{ id: 'c9', name: 'c' }, { id: 'c1', name: 'b' }, { id: 'c1', name: 'a' }]],
    ['more results than calls in a group', [{ id: 'c2', name: 'c' }, { id: 'c1', name: 'b' }, { id: 'c1', name: 'b' }]],
    ['a name no call of the id has', [{ id: 'c2', name: 'c' }, { id: 'c1', name: 'z' }, { id: 'c1', name: 'a' }]],
  ]) assert.deepEqual(place(broken, calls), broken, `unplaceable (${why}): the whole step keeps row order`);
  assert.deepEqual(place([{ id: 'c2' }, { id: 'c1', name: 'b' }, { id: 'c1', name: 'a' }], calls).map(row => row.id + (row.name ?? '')), ['c1a', 'c1b', 'c2'], 'an id with one call needs no name');
});

test('core minted ids: each vector is a response with a missing and an empty tool-call id, and a shape every minted id must meet', () => {
  const { minted } = vectors.core;
  assert.ok(typeof minted.note === 'string' && minted.note.length > 0, 'the minted section carries its note');
  const ulid = '[0-9A-HJKMNP-TV-Z]{26}';
  const patterns = { 'openai-chat': `^openai_${ulid}$`, mistral: '^[a-zA-Z0-9]{9}$', 'openai-responses': `^openai_${ulid}$`, anthropic: `^anthropic_${ulid}$` };
  assert.deepEqual(minted.vectors.map(vector => vector.provider).sort(), Object.keys(patterns).sort(), 'Chat Completions, Mistral, Responses and Anthropic');
  for (const vector of minted.vectors) {
    assert.deepEqual(Object.keys(vector).sort(), ['delivery', 'expected', 'id', 'provider', 'response', 'title'], `${vector.id}: keys`);
    assert.deepEqual(vector.delivery.slice().sort(), ['complete', 'streamed'], `${vector.id}: both deliveries`);
    const calls = vector.response.tool_calls;
    const minting = vector.provider === 'openai-responses' ? 'call_id' : 'id';
    assert.ok(calls.some(entry => !Object.hasOwn(entry, minting)), `${vector.id}: a call with no ${minting}`);
    assert.ok(calls.some(entry => entry[minting] === ''), `${vector.id}: a call with a ${minting} of ""`);
    const providerForm = {
      'openai-responses': entry => entry.type === 'function_call' && typeof entry.id === 'string' && entry.id !== '' && typeof entry.name === 'string' && typeof entry.arguments === 'string',
      anthropic: entry => entry.type === 'tool_use' && typeof entry.name === 'string' && entry.input !== null && typeof entry.input === 'object' && !Array.isArray(entry.input),
    }[vector.provider] ?? (entry => typeof entry.function?.name === 'string' && typeof entry.function?.arguments === 'string');
    assert.ok(calls.every(providerForm), `${vector.id}: calls in the provider's form`);
    assert.deepEqual(Object.keys(vector.expected), ['shape'], `${vector.id}: a shape, not bytes`);
    const { shape } = vector.expected;
    const patternKey = vector.provider === 'openai-responses' ? 'call_id_pattern' : 'id_pattern';
    const shapeKeys = vector.provider === 'openai-responses' ? ['call_id_pattern', 'item_ids', 'replay', 'unique_in_step'] : ['id_pattern', 'replay', 'unique_in_step'];
    assert.deepEqual(Object.keys(shape).sort(), shapeKeys, `${vector.id}: shape keys`);
    assert.equal(shape[patternKey], patterns[vector.provider], `${vector.id}: the provider's id format`);
    if (vector.provider === 'openai-responses') assert.deepEqual(shape.item_ids, calls.map(entry => entry.id), `${vector.id}: each call keeps its item id`);
    assert.equal(shape.unique_in_step, true, vector.id);
    assert.equal(shape.replay, 'sent', vector.id);
    const pattern = new RegExp(shape[patternKey]);
    assert.ok(!pattern.test(''), `${vector.id}: the pattern refuses an empty id`);
  }
  const sample = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  assert.match(`openai_${sample}`, new RegExp(patterns['openai-chat']), 'a ULID after the provider prefix');
  assert.match(`anthropic_${sample}`, new RegExp(patterns.anthropic), 'a ULID after the provider prefix, for Anthropic');
  assert.match(`mistral_${sample}`.slice(-9), new RegExp(patterns.mistral), 'the last nine characters, for Mistral');
  assert.doesNotMatch(`openai_${'I'.repeat(26)}`, new RegExp(patterns['openai-chat']), 'Crockford base 32 only');
});

test('core: calls missing from stored content are appended after it, renamed on a collision, sent with empty arguments when unusable and answered', () => {
  const byId = id => core.find(vector => vector.id === id);
  const plain = byId('core-anthropic-call-missing-from-blocks-appended');
  const assistant = vector => vector.expected.messages.find(m => m.role === 'assistant').content;
  const stored = vector => vector.messages.find(m => m.role === 'assistant').content_blocks;
  assert.deepEqual(assistant(plain).slice(0, stored(plain).length), stored(plain), 'the stored blocks come first, as stored');
  assert.deepEqual(assistant(plain).slice(stored(plain).length).map(block => block.id), ['toolu_b'], 'then the appended call, under its own id');
  const renamed = byId('core-anthropic-call-missing-from-blocks-renamed');
  assert.deepEqual(assistant(renamed).slice(0, stored(renamed).length), stored(renamed), 'the stored block keeps its id');
  assert.deepEqual(assistant(renamed).slice(stored(renamed).length).map(block => [block.id, block.input]), [['toolu_x_1', { q: 'y' }]], 'the appended call takes the next free id');
  const unusable = message => message.tool_calls.find(call => typeof call.arguments === 'string');
  const claims = (vector, message, call) => vector.messages.some(m => m.role === 'assistant' && [...(m.content_blocks ?? []), ...(m.output_items ?? [])].some(entry => (entry.type === 'tool_use' && entry.id === call.id) || (entry.type === 'function_call' && entry.call_id === call.call_id)));
  const sentArguments = (vector, call) => vector.provider === 'anthropic'
    ? vector.expected.messages.filter(m => m.role === 'assistant').flatMap(m => m.content).find(block => block.type === 'tool_use' && block.id === call.id).input
    : vector.expected.items.find(item => item.type === 'function_call' && item.call_id === call.call_id).arguments;
  const unclaimedAnswered = ['core-anthropic-appended-call-unusable-arguments', 'core-responses-appended-call-unusable-arguments', ...['anthropic', 'responses'].flatMap(provider => ['answered-empty-' + (provider === 'anthropic' ? 'blocks' : 'items'), 'answered-text-only-' + (provider === 'anthropic' ? 'blocks' : 'items'), 'answered-beside-stored-call'].map(shape => `core-${provider}-unusable-arguments-${shape}`))];
  for (const id of unclaimedAnswered) {
    const vector = byId(id);
    const message = vector.messages.find(m => m.role === 'assistant');
    const call = unusable(message);
    assert.ok(call, `${id}: a call with unusable arguments`);
    assert.ok(!claims(vector, message, call), `${id}: no stored entry claims its id`);
    assert.ok(vector.messages.some(m => m.role === 'tool_results' && m.results.some(result => result.id === call.id)), `${id}: answered`);
    assert.ok(!vector.expected.refused, `${id}: sent`);
    assert.deepEqual(sentArguments(vector, call), vector.provider === 'anthropic' ? {} : '{}', `${id}: with empty arguments`);
    assert.ok(!JSON.stringify(vector.expected).includes(JSON.stringify(call.arguments)), `${id}: the unusable text is never sent`);
  }
  for (const provider of ['anthropic', 'responses']) {
    const unanswered = byId(`core-${provider}-unusable-arguments-unanswered`);
    const call = unusable(unanswered.messages.find(m => m.role === 'assistant'));
    assert.ok(!unanswered.messages.some(m => m.role === 'tool_results' && m.results.some(result => result.id === call.id)), 'unanswered');
    assert.deepEqual(unanswered.expected, { refused: 'malformed_tool_call_arguments' });
    for (const [suffix, refused] of [['same-name-other-arguments', 'malformed_tool_call_arguments'], ['other-name', 'malformed_tool_call_arguments'], ['same-name-other-unreadable-text', 'malformed_tool_call_arguments'], ['same-name-same-text', null]]) {
      const id = `core-${provider}-unusable-arguments-claimed-${suffix}`;
      const vector = byId(id);
      const message = vector.messages.find(m => m.role === 'assistant');
      assert.ok(claims(vector, message, unusable(message)), `${id}: a stored entry claims its id`);
      if (refused) assert.deepEqual(vector.expected, { refused }, id);
      else assert.deepEqual(sentArguments(vector, unusable(message)), provider === 'anthropic' ? {} : '{}', `${id}: the stored entry holds it and is sent with empty arguments`);
    }
  }
});

test('core: an empty Responses item id is no item id; a stored block without an id is refused unless it is another type; a stored block or item sharing a call\'s id with another tool name or other arguments is refused', () => {
  const byId = id => core.find(vector => vector.id === id);
  const empty = byId('core-responses-empty-item-id-is-no-item-id');
  const sentCall = empty.expected.items.find(item => item.type === 'function_call');
  assert.ok(!Object.hasOwn(sentCall, 'id'), 'sent with no id key');
  assert.equal(sentCall.call_id, 'call_1');
  for (const [id, type] of [['core-anthropic-stored-tool-use-without-id', 'tool_use'], ['core-anthropic-stored-tool-result-without-id', 'tool_result']]) {
    const block = byId(id).messages.find(m => m.role === 'assistant').content_blocks[0];
    assert.equal(block.type, type, id);
    assert.ok(!Object.hasOwn(block, 'id') && !Object.hasOwn(block, 'tool_use_id'), `${id}: no id key`);
    assert.deepEqual(byId(id).expected, { refused: 'invalid_tool_call_id' }, id);
  }
  const other = byId('core-anthropic-stored-block-without-id-key-other-type');
  const thinking = other.messages.find(m => m.role === 'assistant').content_blocks.find(block => block.type === 'thinking');
  assert.ok(!Object.hasOwn(thinking, 'id'), 'another block type, with no id');
  assert.ok(other.expected.messages.find(m => m.role === 'assistant').content.some(block => JSON.stringify(block) === JSON.stringify(thinking)), 'sent as stored');
  const stored = message => message.content_blocks?.[0] ?? message.output_items[0];
  const storedArguments = entry => entry.input ?? JSON.parse(entry.arguments);
  for (const [suffix, nameDiffers, argumentsDiffer, refused] of [
    ['other-name', true, false, 'unreplayable_stored_content'],
    ['other-arguments', false, true, 'duplicate_tool_call_id'],
    ['other-name-and-arguments', true, true, 'unreplayable_stored_content'],
  ]) {
    for (const id of [`core-anthropic-stored-block-${suffix}`, `core-responses-stored-item-${suffix}`]) {
      const vector = byId(id);
      const message = vector.messages.find(m => m.role === 'assistant');
      const [call, entry] = [message.tool_calls[0], stored(message)];
      assert.equal(entry.id, call.id, `${id}: the stored entry shares the call's id`);
      if (vector.provider === 'openai-responses') assert.equal(entry.call_id, call.call_id, `${id}: and its call_id`);
      assert.equal(entry.name !== call.name, nameDiffers, `${id}: tool name`);
      assert.equal(JSON.stringify(storedArguments(entry)) !== JSON.stringify(call.arguments), argumentsDiffer, `${id}: arguments`);
      assert.ok(vector.messages.some(m => m.role === 'tool_results' && m.results.some(result => result.id === call.id)), `${id}: answered`);
      assert.deepEqual(vector.expected, { refused }, id);
    }
  }
  const byCallId = byId('core-responses-result-pairs-by-call-id');
  const lastResult = byCallId.messages.at(-1).results[0];
  assert.ok(!byCallId.messages.some(m => m.role === 'assistant' && m.tool_calls.some(call => call.id === lastResult.id)), 'the result\'s item id names no call');
  assert.deepEqual(byCallId.expected.items.at(-1), { type: 'function_call_output', call_id: 'call_a_1', output: 'ok 2' }, 'it pairs by call_id, under the renamed call_id');
});

test('a step\'s results are placed together across all of its tool-result messages, each message keeping its count', () => {
  const harness = vectors.vectors.find(vector => vector.id === 'results-split-over-two-messages-placed-together');
  const coreForm = core.find(vector => vector.id === 'core-results-split-over-two-messages-placed-together');
  for (const vector of [harness, coreForm]) {
    const resultMessages = vector.messages.filter(m => m.role === 'tool_results');
    assert.equal(resultMessages.length, 2, `${vector.id}: two result messages`);
    assert.ok(resultMessages.every(m => m.results.length === 1), `${vector.id}: one result in each`);
    const calls = vector.messages.find(m => m.role === 'assistant' && m.tool_calls.length > 0).tool_calls;
    // Placed one message at a time, each lone result stays put, and the first
    // (plain) then pairs with the first call (gated): a contradiction.
    const alone = resultMessages.flatMap(m => inCallOrder(m.results, calls, call => call.id, call => call.name));
    assert.notEqual(alone[0].name, calls[0].name, `${vector.id}: placing each message alone would pair plain with gated`);
  }
  assert.deepEqual(harness.expected.sent.filter(m => m.role === 'tool_results').map(m => m.results.map(result => [result.id, result.content])), [[['c1', 'ok gated']], [['c1_1', 'ok plain']]], 'harness: call order across both messages');
  assert.deepEqual(coreForm.expected.messages.filter(m => m.role === 'user' && Array.isArray(m.content) && m.content.some(block => block.type === 'tool_result')).map(m => m.content.map(block => [block.tool_use_id, block.content])), [[['c1', 'ok gated']], [['c1_1', 'ok plain']]], 'core: the same, one user message per result message');
});

test('core: a ghost result matches only its own step; stored result blocks pair only with a call block of their kind', () => {
  const byId = id => core.find(vector => vector.id === id);
  const ghost = byId('core-responses-ghost-result-matches-only-its-step');
  const ghostResult = ghost.messages[2].results.find(result => !Object.hasOwn(result, 'call_id'));
  assert.ok(!ghost.messages[1].tool_calls.some(call => call.id === ghostResult.id || call.call_id === ghostResult.id), 'the ghost names no call of its step');
  assert.ok(ghost.messages[3].tool_calls.some(call => call.id === ghostResult.id), 'a later step\'s call has the ghost\'s id as its item id');
  assert.ok(ghost.expected.items.some(item => item.type === 'function_call_output' && item.call_id === ghostResult.id && item.output === ghostResult.content), 'the ghost is sent under its own id');
  const later = ghost.expected.items.filter(item => item.type === 'function_call').at(-1);
  assert.notEqual(later.id, ghostResult.id, 'the later call is renamed, not paired with the ghost');
  assert.equal(later.call_id, 'call_2');

  const kind = byId('core-anthropic-result-blocks-pair-by-kind');
  const content = kind.expected.messages.find(m => m.role === 'assistant').content;
  const server = content.find(block => block.type === 'server_tool_use');
  const client = content.find(block => block.type === 'tool_use');
  assert.equal(content.find(block => block.type === 'web_search_tool_result').tool_use_id, server.id, 'the server result names the server call');
  assert.notEqual(client.id, server.id, 'the client call takes its own wire id');
  assert.deepEqual(kind.expected.messages.at(-1).content.map(block => block.tool_use_id), [client.id], 'the client result names the client call');
  const other = byId('core-anthropic-result-block-of-other-kind');
  const blocks = other.messages.find(m => m.role === 'assistant').content_blocks;
  assert.ok(!blocks.some(block => block.type === 'server_tool_use' || block.type === 'mcp_tool_use'), 'no server call block in the turn');
  assert.deepEqual(other.expected, { refused: 'duplicate_tool_call_id' });
});
