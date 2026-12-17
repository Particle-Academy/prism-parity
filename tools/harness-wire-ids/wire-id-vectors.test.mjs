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
// are all different is never reordered. Otherwise each result is placed at the
// step's only call with its id, or, where the id repeats, at the only call with
// its id and its tool name; if any result cannot be placed (no name where its id
// repeats, a name several such calls share, no matching call, or a call already
// taken), the whole step keeps its stored order. The sort is stable; arguments
// never decide.
const inCallOrder = (results, calls, keyOf, nameOf) => {
  const keys = calls.map(keyOf);
  if (new Set(keys).size === keys.length) return results.slice();
  const taken = new Set();
  const placed = [];
  for (const [position, result] of results.entries()) {
    const same = calls.flatMap((call, index) => (keyOf(call) === result.id ? [index] : []));
    let index;
    if (same.length === 1) {
      [index] = same;
    } else {
      if (same.length === 0 || typeof result.name !== 'string') return results.slice();
      const byName = same.filter(candidate => nameOf(calls[candidate]) === result.name);
      if (byName.length !== 1) return results.slice();
      [index] = byName;
    }
    if (taken.has(index)) return results.slice();
    taken.add(index);
    placed.push({ result, index, position });
  }
  return placed.sort((a, b) => a.index - b.index || a.position - b.position).map(entry => entry.result);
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
    let calls = null;
    vector.messages.forEach((message, index) => {
      const sent = vector.expected.sent[index];
      if (message.role === 'assistant') {
        if (message.tool_calls.length === 0) return;
        message.tool_calls.forEach((call, position) => {
          if (!seen.has(call.id)) assert.equal(sent.tool_calls[position].id, call.id, `${vector.id}: a first use keeps its id`);
          seen.add(call.id);
        });
        calls = message.tool_calls.map((call, position) => ({ name: call.call_id ?? call.id, tool: call.name, wire: sent.tool_calls[position] }));
        return;
      }
      assert.equal(sent.results.length, message.results.length, vector.id);
      const ordered = inCallOrder(message.results, calls, call => call.name, call => call.tool);
      const taken = new Map();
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
  for (const id of ['fewer-results-than-calls', 'more-results-than-calls', 'late-result', 'results-stored-out-of-call-order-same-name', 'results-mixed-step-keeps-stored-order']) {
    assert.deepEqual(vectors.vectors.find(entry => entry.id === id).expected, { refused: 'duplicate_tool_call_id' }, id);
  }
  for (const id of ['no-results-yet', 'text-only-message-between', 'result-for-an-unseen-id', 'results-stored-out-of-call-order-named', 'results-distinct-ids-keep-stored-order']) {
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
// stored item or block that holds no call of the message.
const callsOf = (vector, message) => {
  const calls = message.tool_calls.map(call => ({ key: call.id, call_id: call.call_id, id: call.id, name: call.name, arguments: call.arguments }));
  for (const item of message.output_items ?? []) {
    if (item.type === 'function_call' && !message.tool_calls.some(call => call.call_id === item.call_id)) calls.push({ key: item.id, call_id: item.call_id, id: item.id, name: item.name, arguments: JSON.parse(item.arguments) });
  }
  for (const block of message.content_blocks ?? []) {
    if (block.type === 'tool_use' && !message.tool_calls.some(call => call.id === block.id && JSON.stringify(call.arguments) === JSON.stringify(block.input))) calls.push({ key: block.id, id: block.id, name: block.name, arguments: block.input });
  }
  return calls;
};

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
    for (const call of expected) assert.ok(sent.some(entry => entry.name === call.name && JSON.stringify(entry.arguments) === JSON.stringify(call.arguments)), `${vector.id}: ${call.name} ${JSON.stringify(call.arguments)} is sent`);
  }
});

test('core: same-id results go with their calls in message order, each under the wire id of the call it answers', () => {
  for (const vector of coreSent) {
    const sent = sentCalls(vector);
    const results = sentResults(vector);
    let calls = [];
    let position = 0;
    for (const message of vector.messages) {
      if (message.role === 'assistant') {
        const own = callsOf(vector, message);
        if (own.length > 0) calls = own;
        continue;
      }
      if (message.role !== 'tool_results') continue;
      const taken = new Map();
      for (const result of inCallOrder(message.results, calls, call => call.key, call => call.name)) {
        const wire = results[position++];
        assert.ok(wire, `${vector.id}: result ${position - 1} is sent`);
        assert.equal(wire.content, result.content, `${vector.id}: result ${position - 1} keeps its content`);
        const named = calls.filter(call => call.key === result.id);
        if (named.length === 0) {
          assert.equal(wire.wire, result.call_id ?? result.id, `${vector.id}: a result naming no call is sent under its call_id, else its own id`);
          continue;
        }
        const index = taken.get(result.id) ?? 0;
        taken.set(result.id, index + 1);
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
    ['core-results-mixed-step-keeps-stored-order', 'duplicate_tool_call_id'],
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
  let calls = [];
  let found = 0;
  for (const message of vector.messages) {
    if (message.role === 'assistant') {
      const own = callsOf(vector, message);
      if (own.length > 0) calls = own;
    } else if (message.role === 'tool_results') {
      const taken = new Map();
      for (const result of inCallOrder(message.results, calls, call => call.key, call => call.name)) {
        const named = calls.filter(call => call.key === result.id);
        if (named.length === 0) continue;
        const index = taken.get(result.id) ?? 0;
        taken.set(result.id, index + 1);
        if (Object.hasOwn(result, 'arguments') && JSON.stringify(result.arguments) !== JSON.stringify(named[index].arguments)) found += 1;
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

test('a step is reordered only when every result can be placed, and never when its call ids are all different', () => {
  const both = id => [vectors.vectors.find(vector => vector.id === id), core.find(vector => vector.id === `core-${id}`)];
  const stepOf = vector => ({
    calls: vector.messages.find(m => m.role === 'assistant' && m.tool_calls.length > 0).tool_calls,
    stored: vector.messages.find(m => m.role === 'tool_results').results,
  });
  // A partial reorder: move each id's results by name within the places that id
  // holds, wherever that id alone can be placed. The rule does not do this.
  const partial = (results, calls) => {
    const out = results.slice();
    for (const id of new Set(results.map(result => result.id))) {
      const names = calls.filter(call => call.id === id).map(call => call.name);
      if (names.length < 2 || new Set(names).size !== names.length) continue;
      const places = results.flatMap((result, index) => (result.id === id ? [index] : []));
      const own = places.map(index => results[index]);
      if (own.some(result => !names.includes(result.name))) continue;
      own.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name)).forEach((result, k) => { out[places[k]] = result; });
    }
    return out;
  };
  const contradicts = (results, calls) => {
    const taken = new Map();
    return results.some(result => {
      const same = calls.filter(call => call.id === result.id);
      const index = taken.get(result.id) ?? 0;
      taken.set(result.id, index + 1);
      const call = same[index];
      return call !== undefined && (result.name !== call.name || JSON.stringify(result.arguments) !== JSON.stringify(call.arguments));
    });
  };

  for (const vector of both('results-mixed-step-keeps-stored-order')) {
    const { calls, stored } = stepOf(vector);
    assert.deepEqual(inCallOrder(stored, calls, call => call.id, call => call.name), stored, `${vector.id}: one result cannot be placed, so the whole step keeps its stored order`);
    assert.ok(contradicts(stored, calls), `${vector.id}: in stored order the results contradict their calls`);
    assert.ok(!contradicts(partial(stored, calls), calls), `${vector.id}: a partial reorder would send it, which the rule does not do`);
    assert.deepEqual(vector.expected, { refused: 'duplicate_tool_call_id' }, `${vector.id}: refused`);
  }

  for (const vector of both('results-distinct-ids-keep-stored-order')) {
    const { calls, stored } = stepOf(vector);
    assert.equal(new Set(calls.map(call => call.id)).size, calls.length, `${vector.id}: the call ids are all different`);
    assert.notDeepEqual(stored.map(result => result.id), calls.map(call => call.id), `${vector.id}: the results are stored out of call order`);
    const sentPairs = vector.expected.sent
      ? vector.expected.sent.find(m => m.role === 'tool_results').results.map(result => [result.id, result.content])
      : vector.expected.messages.filter(m => m.role === 'user' && Array.isArray(m.content)).flatMap(m => m.content.filter(block => block.type === 'tool_result').map(block => [block.tool_use_id, block.content]));
    assert.deepEqual(sentPairs, stored.map(result => [result.id, result.content]), `${vector.id}: sent in stored order, each under its own id`);
  }

  for (const id of ['results-stored-out-of-call-order-named', 'results-stored-out-of-call-order-same-name']) {
    for (const vector of both(id)) {
      const { calls, stored } = stepOf(vector);
      const placed = inCallOrder(stored, calls, call => call.id, call => call.name);
      if (id.endsWith('named')) {
        assert.deepEqual(placed.map(result => result.name), calls.map(call => call.name), `${vector.id}: every result placed, so the step takes call order`);
      } else {
        assert.deepEqual(placed, stored, `${vector.id}: a shared name cannot place, so the step keeps its stored order`);
      }
    }
  }
});
