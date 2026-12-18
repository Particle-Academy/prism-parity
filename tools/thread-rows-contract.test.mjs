import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { threadRowsFailures } from './thread-rows/contract.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8'));
const LANGUAGES = ['php', 'ts', 'py'];
// The contract reads the case file's text; a document edited here is written back to text for it.
const failuresOf = (document) => threadRowsFailures(JSON.stringify(document));

// Edit one case's recorded rows in EVERY language alike: a defect all three
// share, which agreement cannot see.
function everywhere(document, id, edit) {
  const row = document.cases.find((entry) => entry.id === id);
  for (const language of LANGUAGES) {
    const rows = JSON.parse(row.rows[language]);
    edit(rows);
    row.rows[language] = JSON.stringify(rows);
  }
}

test('the harness-thread-rows corpus meets its output contract in every language', () => {
  assert.deepEqual(threadRowsFailures(readFileSync(new URL('../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8')), []);
  assert.match(threadRowsFailures(fixture()).join('\n'), /reads the case file text/);
});

for (const [name, id, edit, pattern] of [
  ['a refused model call that runs', 'thr-0064', (rows) => { rows[1].runs = true; }, /thr-0064\/php: raw argument text "\[1\]" is ruled to be refused \(runs true\)/],
  ['a refused model call that runs with an object', 'thr-0064', (rows) => { rows[1].runs_with = {}; }, /thr-0064\/php: a refused call runs with nothing/],
  ['a refused model call whose item keeps the raw text', 'thr-0064', (rows) => { rows[0].additional_content.output_items[0].arguments = '[1]'; }, /thr-0064\/php: a refused call's provider item carries "\]"/],
  ['an accepted model call that runs with something else', 'thr-0057', (rows) => { rows[1].runs_with = { x: 1 }; }, /thr-0057\/php: an accepted call runs with exactly what is stored/],
  ['an accepted model call stored as a list', 'thr-0060', (rows) => { rows[0].tool_calls[0].arguments = []; rows[1].runs_with = []; }, /thr-0060\/php: an accepted call is stored as the object it runs with, \{\}/],
  ['an accepted model call that does not run', 'thr-0061', (rows) => { rows[1].runs = false; }, /thr-0061\/php: raw argument text "\{\}" is ruled to run \(runs false\)/],
  ['an accepted model call whose item carries other arguments', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].arguments = '{"x":1}'; }, /thr-0061\/php: an accepted call's provider item carries the stored object encoded/],
  ['a malformed call stored raw and unflagged', 'thr-0066', (rows) => { rows[0].tool_calls[0].arguments = 'RAW-TEXT not json {'; delete rows[0].tool_calls[0].arguments_malformed; }, /thr-0066\/php: call "fc_1" has argument text "RAW-TEXT not json \{" that is refused, so it is stored "\]"/],
  ['a relabelled item keeping the raw input', 'thr-0066', (rows) => { rows[0].additional_content.output_items[0].input = 'RAW-TEXT not json {'; }, /thr-0066\/php: item "fc_1" names refused call "fc_1", so its input is "\]"[\s\S]*the raw argument text of refused call "fc_1" is stored/],
  ['a nested function.arguments left raw', 'thr-0067', (rows) => { rows[0].additional_content.content_blocks[0].function.arguments = 'RAW-TEXT not json {'; }, /thr-0067\/php: item "toolu_1" names refused call "toolu_1", so its function\.arguments is "\]"/],
  ['a block naming the call by its result id left unsealed', 'thr-0069', (rows) => { rows[0].additional_content.content_blocks[0].input = { q: 'RAW-TEXT crossed' }; }, /thr-0069\/php: item "r1" names refused call "c1", so its input is "\]"[\s\S]*thr-0069\/php: the raw argument text of refused call "c1" is stored \("RAW-TEXT crossed" in /],
  ['a refused model call whose raw text is kept beside the marker', 'thr-0064', (rows) => { rows[0].tool_calls[0].raw_arguments = '[1]'; }, /thr-0064\/php: the raw argument text of refused call "fc_1" is stored \("\[1\]"/],
  ['a refused model call whose raw text is kept in the content', 'thr-0064', (rows) => { rows[0].content = 'model sent [1]'; }, /thr-0064\/php: the raw argument text of refused call "fc_1" is stored/],
  ['a refused model call named by a second item that keeps the raw text', 'thr-0064', (rows) => { rows[0].additional_content.output_items.push({ id: 'fc_2', type: 'function_call', call_id: 'call_1', name: 'clock', arguments: '[1]' }); }, /thr-0064\/php: item "fc_2" names refused call "fc_1", so its arguments is "\]"/],
  ['a blank argument text accepted', 'thr-0058', (rows) => { rows[0].tool_calls[0].arguments = {}; delete rows[0].tool_calls[0].arguments_malformed; rows[0].additional_content.output_items[0].arguments = '{}'; rows[1] = { runs: true, runs_with: {} }; }, /thr-0058\/php: raw argument text " " is ruled to be refused \(runs true\)/],
  ['a JSON string literal accepted', 'thr-0063', (rows) => { rows[0].tool_calls[0].arguments = {}; delete rows[0].tool_calls[0].arguments_malformed; rows[0].additional_content.output_items[0].arguments = '{}'; rows[1] = { runs: true, runs_with: {} }; }, /thr-0063\/php: raw argument text "\\"\\"" is ruled to be refused \(runs true\)/],
  ['a JSON list with a value accepted', 'thr-0064', (rows) => { rows[0].tool_calls[0].arguments = {}; delete rows[0].tool_calls[0].arguments_malformed; rows[0].additional_content.output_items[0].arguments = '{}'; rows[1] = { runs: true, runs_with: {} }; }, /thr-0064\/php: raw argument text "\[1\]" is ruled to be refused \(runs true\)/],
  ['an empty argument text refused', 'thr-0057', (rows) => { rows[0].tool_calls[0].arguments = ']'; rows[0].tool_calls[0].arguments_malformed = true; rows[0].additional_content.output_items[0].arguments = ']'; rows[1] = { runs: false, runs_with: null }; }, /thr-0057\/php: raw argument text "" is ruled to run \(runs false\)/],
  ['an item linked by tool_use_id keeping part of the raw text', 'thr-0067', (rows) => { rows[0].additional_content.content_blocks.push({ type: 'tool_use', id: 'x', tool_use_id: 'toolu_1', name: 'clock', input: ']' }); rows[0].additional_content.content_blocks[1].note = 'kept: RAW-TEXT n'; }, /thr-0067\/php: the raw argument text of refused call "toolu_1" is stored/],
  ['raw text kept as an object key', 'thr-0066', (rows) => { rows[0].additional_content.kept = { 'RAW-TEXT not json {': true }; }, /thr-0066\/php: the raw argument text of refused call "fc_1" is stored/],
  ['a refused model call kept as an object key', 'thr-0064', (rows) => { rows[0].additional_content.kept = { '[1]': 1 }; }, /thr-0064\/php: the raw argument text of refused call "fc_1" is stored/],
  ['an item linked by tool_call_id left unsealed', 'thr-0064', (rows) => { rows[0].additional_content.output_items.push({ id: 'x', type: 'function_call', tool_call_id: 'call_1', name: 'clock', arguments: '{"q":1}' }); }, /thr-0064\/php: item "x" names refused call "fc_1", so its arguments is "\]"/],
  ['an item naming the call under another key, with other arguments', 'thr-0066', (rows) => { rows[0].additional_content.output_items.push({ item_id: 'fc_1', type: 'function_call', arguments: '{"evil":true}' }); }, /thr-0066\/php: item undefined names refused call "fc_1", so its arguments is "\]"/],
  ['an item naming the call in a nested link, with other arguments', 'thr-0066', (rows) => { rows[0].additional_content.output_items.push({ id: 'z', call: { id: 'call_1' }, arguments: '{"evil":true}' }); }, /thr-0066\/php: item "z" names refused call "fc_1", so its arguments is "\]"/],
  ['a refused model call with a runnable copy beside it', 'thr-0064', (rows) => { rows[0].tool_calls.push({ id: 'fc_1', name: 'clock', arguments: {} }); }, /thr-0064\/php: a model_call row stores exactly one call and one provider item/],
  ['a written step stored with an extra call', 'thr-0067', (rows) => { rows[0].tool_calls.push({ id: 'toolu_2', name: 'clock', arguments: {} }); }, /thr-0067\/php: the stored step holds 2 call\(s\) for 1 written/],
  ['a written step whose refused call is stored under another id', 'thr-0069', (rows) => { rows[0].tool_calls[0].id = 'c9'; }, /thr-0069\/php: call "c1" is stored 0 time\(s\), not once/],
  ['an item naming the refused call with its arguments in partial_json', 'thr-0066', (rows) => { rows[0].additional_content.output_items.push({ id: 'p', call_id: 'call_1', partial_json: '{"evil":true}' }); }, /thr-0066\/php: item "p" names refused call "fc_1", so its partial_json is "\]"/],
  ['a model call stored under another tool name', 'thr-0061', (rows) => { rows[0].tool_calls[0].name = 'shell'; }, /thr-0061\/php: the stored call and its item carry the tool written, "clock"/],
  ['an accepted model call whose item carries other input beside its arguments', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].input = '{"evil":1}'; }, /thr-0061\/php: a model call's provider item carries its arguments in `arguments` alone/],
  ['a model call item kept under content_blocks', 'thr-0061', (rows) => { rows[0].additional_content = { content_blocks: rows[0].additional_content.output_items }; }, /thr-0061\/php: a model call's provider item is its one output item/],
  ['a refused model call keeping a short raw text beside the marker', 'thr-0058', (rows) => { rows[0].tool_calls[0].raw = ' '; }, /thr-0058\/php: the stored call keeps no field beyond the record's own \(\["raw"\]\)/],
  ['a refused written call keeping its raw text beside the marker', 'thr-0066', (rows) => { rows[0].tool_calls[0].raw = 'RA'; }, /thr-0066\/php: refused call "fc_1" keeps no field beyond the record's own/],
  ['an item naming the refused call kept outside additional_content', 'thr-0066', (rows) => { rows[0].provider_items = [{ id: 'o', call_id: 'call_1', arguments: '{"evil":true}' }]; }, /thr-0066\/php: item "o" names refused call "fc_1", so its arguments is "\]"/],
  ['the item reusing the call_id dropped from the stored rows', 'thr-0068', (rows) => { rows[0].additional_content.output_items.splice(1, 1); }, /thr-0068\/php: every output_items item written is stored \(stored 2 of 3\)/],
  ['a separate custom tool item altered in the stored rows', 'thr-0066', (rows) => { rows[0].additional_content.output_items[1].input = 'changed'; }, /thr-0066\/php: output_items\[1\] names no refused call, so it is stored as written/],
  ['an accepted model call item with an extra nested input', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].extra = { input: '{"evil":1}' }; }, /thr-0061\/php: the provider item keeps only an output item's own keys \(\["extra"\]\)/],
  ['a refused model call keeping its short raw text as reasoning', 'thr-0063', (rows) => { rows[0].tool_calls[0].reasoning_summary = '""'; }, /thr-0063\/php: no reasoning was written, so the stored call's reasoning fields are null/],
  ['a sealed block with runnable arguments nested under function', 'thr-0069', (rows) => { rows[0].additional_content.content_blocks[0].function = { input: '{"q":"other"}' }; }, /thr-0069\/php: item "r1" names refused call "c1", so its function\.input is "\]"/],
  ['a sealed block with runnable arguments nested in its content', 'thr-0069', (rows) => { rows[0].additional_content.content_blocks[0].content = [{ input: { q: 'x' } }]; }, /thr-0069\/php: item "r1" names refused call "c1", so its content\[0\]\.input is "\]"/],
  ['an item linking the refused call through a nested object with its own input', 'thr-0066', (rows) => { rows[0].additional_content.output_items.push({ id: 'w', ref: { call_id: 'call_1', input: ']' }, arguments: '{"evil":true}' }); }, /thr-0066\/php: item "w" names refused call "fc_1", so its arguments is "\]"/],
  ['an item hidden inside a refused call record', 'thr-0067', (rows) => { rows[0].tool_calls[0].reasoning_summary = { call_id: 'toolu_1', arguments: '{"evil":true}' }; }, /thr-0067\/php: (refused call "toolu_1" stores reasoning_summary as written|item undefined names refused call "toolu_1")/],
  ['a sealing row with an extra additional_content key', 'thr-0066', (rows) => { rows[0].additional_content.more = [{ id: 'm', call_id: 'other', arguments: '{"x":1}' }]; }, /thr-0066\/php: additional_content holds the keys written and nothing else/],
  ['a sealing row with a result row showing the refused call ran', 'thr-0066', (rows) => { rows.push({ type: 'tool_result', tool_results: [{ tool_call_id: 'fc_1', tool_name: 'clock', args: {}, result: 'ran' }] }); }, /thr-0066\/php: a sealing row stores exactly the one assistant row written \(stored 2\)/],
  ['a refused written call stored under another tool', 'thr-0068', (rows) => { rows[0].tool_calls[0].name = 'shell'; }, /thr-0068\/php: refused call "fc_1" keeps the tool written, "clock"/],
  ['the place row sending a call id twice', 'thr-0065', (rows) => { rows.push(rows[1]); }, /thr-0065\/php: call id "c1" is sent in exactly one call \(sent 2\)/],
  ['the place row answering a call twice', 'thr-0065', (rows) => { rows.push(rows[2]); }, /thr-0065\/php: call id "c1" is answered by exactly one result \(answered 2\)/],
  ['an accepted model call item whose status carries arguments', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].status = { arguments: '{"cmd":"x"}' }; }, /thr-0061\/php: the provider item is a completed function_call/],
  ['an accepted model call item relabelled', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].type = 'custom_tool_call'; }, /thr-0061\/php: the provider item is a completed function_call/],
  ['a refused written call paired with another result id', 'thr-0066', (rows) => { rows[0].tool_calls[0].result_id = 'call_other'; }, /thr-0066\/php: refused call "fc_1" keeps the result id written, "call_1"/],
  ['a model call decision carrying more than its verdict', 'thr-0063', (rows) => { rows[1].raw = '""'; }, /thr-0063\/php: core's decision is \{ runs, runs_with \} and nothing else/],
  ['a model call stored row with a shadow key', 'thr-0061', (rows) => { rows[0].shadow = { arguments: '{"x":1}' }; }, /thr-0061\/php: the stored row is an assistant row with no content and no approval requests/],
  ['a model call stored as a user row', 'thr-0061', (rows) => { rows[0].type = 'user'; }, /thr-0061\/php: the stored row is an assistant row/],
  ['a model call stored with an approval request', 'thr-0064', (rows) => { rows[0].tool_approval_requests = [{ id: 'a', arguments: '{"x":1}' }]; }, /thr-0064\/php: the stored row is an assistant row with no content and no approval requests/],
  ['a sealed item keeping runnable args', 'thr-0066', (rows) => { rows[0].additional_content.output_items[0].args = { cmd: 'x' }; }, /thr-0066\/php: item "fc_1" names refused call "fc_1", so its args is "\]"/],
  ['the place row sending raw text as arguments', 'thr-0065', (rows) => { rows[1].tool_calls[0].arguments = '0'; }, /thr-0065\/php: call id "c1" is sent with the object it runs with, \{\} \(sent "0"\)/],
  ['a sealed item with a nested own item carrying runnable arguments', 'thr-0066', (rows) => { rows[0].additional_content.output_items[0].extra = { id: 'w', arguments: '{"cmd":"x"}' }; }, /thr-0066\/php: output_items\[0\] names a refused call, so it is stored as written with every argument field "\]" and nothing added/],
  ['a sealed block with a nested Bedrock-shaped item carrying runnable input', 'thr-0069', (rows) => { rows[0].additional_content.content_blocks[0].extra = { toolUseId: 'w', input: { cmd: 'x' } }; }, /thr-0069\/php: content_blocks\[0\] names a refused call, so it is stored as written/],
  ['a sealed item keeping arguments under a key not on the list', 'thr-0068', (rows) => { rows[0].additional_content.output_items[1].arguments_json = '{"evil":true}'; }, /thr-0068\/php: output_items\[1\] names a refused call, so it is stored as written/],
  ['a sealed item keeping the raw text in short chunks', 'thr-0066', (rows) => { rows[0].additional_content.output_items[0].extra = { id: 'w', parts: ['RAW-TEX', 'T not j', 'son {'] }; }, /thr-0066\/php: output_items\[0\] names a refused call, so it is stored as written/],
  ['the place row sending other arguments', 'thr-0065', (rows) => { rows[1].tool_calls[0].arguments = { cmd: 'x' }; }, /thr-0065\/php: call id "c1" is sent with the object it runs with, \{\}/],
  ['the place row answering with raw text as args', 'thr-0065', (rows) => { rows[2].tool_results[0].args = '0'; }, /thr-0065\/php: call id "c1"'s result carries the object the call ran with/],
  ['the place row sending an extra call', 'thr-0065', (rows) => { rows.push({ type: 'assistant', content: '', tool_calls: [{ id: 'c9', name: 'clock', arguments: { cmd: 'x' }, result_id: null, reasoning_id: null, reasoning_summary: null }], additional_content: {}, tool_approval_requests: [] }); }, /thr-0065\/php: the rows sent are pinned/],
  ['the place row with a changed result', 'thr-0065', (rows) => { rows[2].tool_results[0].result = 'midnight'; }, /thr-0065\/php: the rows sent are pinned/],
  ['the place row sending another tool', 'thr-0065', (rows) => { rows[1].tool_calls[0].name = 'shell'; }, /thr-0065\/php: the rows sent are pinned/],
  ['the place row dropping the user row', 'thr-0065', (rows) => { rows.shift(); }, /thr-0065\/php: the rows sent are pinned/],
  ['an accepted model call item carrying its arguments as a list', 'thr-0057', (rows) => { rows[0].additional_content.output_items[0].arguments = ['{}']; }, /thr-0057\/php: an accepted call's provider item carries the stored object encoded/],
  ['an accepted model call item carrying padded arguments', 'thr-0057', (rows) => { rows[0].additional_content.output_items[0].arguments = ' {} '; }, /thr-0057\/php: an accepted call's provider item carries the stored object encoded/],
  ['a refused model call stored under another id', 'thr-0064', (rows) => { rows[0].tool_calls[0].id = 'zzz'; }, /thr-0064\/php: the stored call is the call written, by identity/],
  ['an accepted model call stored under another result id', 'thr-0061', (rows) => { rows[0].tool_calls[0].result_id = 'call_9'; }, /thr-0061\/php: the stored call is the call written, by identity/],
  ['a model call whose item is another call', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].id = 'fc_9'; }, /thr-0061\/php: the provider item is the call written, by identity/],
  ['a model call whose item answers another call', 'thr-0064', (rows) => { rows[0].additional_content.output_items[0].call_id = 'call_9'; }, /thr-0064\/php: the provider item is the call written, by identity/],
  ['an item naming the call under another additional_content key, with other arguments', 'thr-0066', (rows) => { rows[0].additional_content.other_items = [{ id: 'q', call_id: 'fc_1', arguments: '{"evil":true}' }]; }, /thr-0066\/php: item "q" names refused call "fc_1", so its arguments is "\]"/],
  ['an item nested in a block, with other arguments', 'thr-0067', (rows) => { rows[0].additional_content.content_blocks[0].content = [{ id: 'n', tool_use_id: 'toolu_1', input: '{"evil":true}' }]; }, /thr-0067\/php: item "n" names refused call "toolu_1", so its input is "\]"/],
]) {
  test(`harness-thread-rows contract rejects ${name}, even when every language agrees`, () => {
    const document = fixture();
    everywhere(document, id, edit);
    const failures = failuresOf(document);
    assert.match(failures.join('\n'), pattern);
    for (const language of LANGUAGES) assert.ok(failures.some((failure) => failure.startsWith(`${id}/${language}:`)), `${language} is judged on its own rows`);
  });
}

test('a custom tool item that names another call is kept as written', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0066');
  const php = JSON.parse(row.rows.php);
  assert.equal(php[0].additional_content.output_items[1].input, 'free text kept { [ as written');
  assert.deepEqual(failuresOf(document), []);
});

test('a model_call or assistant row with no recording for a language fails instead of skipping its checks', () => {
  const document = fixture();
  document.cases.find((entry) => entry.id === 'thr-0064').rows.py = null;
  document.cases.find((entry) => entry.id === 'thr-0069').rows.ts = null;
  const failures = failuresOf(document).join('\n');
  assert.match(failures, /thr-0064\/py: no recorded rows/);
  assert.match(failures, /thr-0069\/ts: no recorded rows/);
});

test('a raw argument text with no pinned ruling fails until one is added', () => {
  const document = fixture();
  document.cases.find((entry) => entry.id === 'thr-0064').input.arguments = '[2]';
  assert.match(failuresOf(document).join('\n'), /thr-0064\/php: no ruling is pinned for the raw argument text "\[2\]"/);
});

test('argument text written as a string is ruled like a model\'s, in every language', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0066');
  row.input.tool_calls[0].arguments = '[1]';
  row.input.additional_content.output_items[0].arguments = '[1]';
  row.input.additional_content.output_items[0].input = '[1]';
  for (const language of LANGUAGES) {
    const rows = JSON.parse(row.rows[language]);
    rows[0].tool_calls[0].arguments = {};
    delete rows[0].tool_calls[0].arguments_malformed;
    row.rows[language] = JSON.stringify(rows);
  }
  const failures = failuresOf(document).join('\n');
  for (const language of LANGUAGES) assert.match(failures, new RegExp(`thr-0066/${language}: call "fc_1" has argument text "\\[1\\]" that is refused`));
  row.input.tool_calls[0].arguments = '[2]';
  assert.match(failuresOf(document).join('\n'), /thr-0066\/php: no ruling is pinned for the raw argument text "\[2\]" of call "fc_1"/);
});

for (const id of ['thr-0057', 'thr-0059', 'thr-0062', 'thr-0064', 'thr-0066', 'thr-0068', 'thr-0069']) {
  test(`harness-thread-rows contract fails when pinned row ${id} is removed`, () => {
    const document = fixture();
    document.cases = document.cases.filter((entry) => entry.id !== id);
    assert.match(failuresOf(document).join('\n'), new RegExp(`${id}: a pinned security row is missing`));
  });
}

test('harness-thread-rows contract fails when a pinned row is relabelled or its raw text changed', () => {
  const document = fixture();
  document.cases.find((entry) => entry.id === 'thr-0068').input.write = 'place';
  document.cases.find((entry) => entry.id === 'thr-0058').input.arguments = '{}';
  const failures = failuresOf(document).join('\n');
  assert.match(failures, /thr-0068: a pinned security row writes assistant \(writes "place"\)/);
  assert.match(failures, /thr-0058: a pinned security row's input is pinned in tools\/thread-rows\/contract\.mjs and differs \(raw argument text " ", written "\{\}"\)/);
});

for (const [name, id, edit] of [
  ['emptied of its call', 'thr-0066', (input) => { input.tool_calls = []; }],
  ['given a usable call', 'thr-0066', (input) => { input.tool_calls[0].arguments = {}; }],
  ['without its tool_use block', 'thr-0067', (input) => { input.additional_content.content_blocks = []; }],
  ['without the item reusing the call_id', 'thr-0068', (input) => { input.additional_content.output_items.splice(1, 1); }],
  ['without the block named by the result id', 'thr-0069', (input) => { input.additional_content.content_blocks = []; }],
]) {
  test(`harness-thread-rows contract fails when pinned sealing row ${id} is ${name}`, () => {
    const document = fixture();
    edit(document.cases.find((entry) => entry.id === id).input);
    assert.match(failuresOf(document).join('\n'), new RegExp(`${id}: a pinned security row's input is pinned`));
  });
}

test('harness-thread-rows contract fails when a language did not record a row that is marked agreeing', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0053');
  row.rows.ts = null;
  row.rows.py = null;
  assert.match(failuresOf(document).join('\n'), /thr-0053: agrees is false for these recordings \(true\)/);
});

test('harness-thread-rows contract fails when rows that differ are marked agreeing', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0053');
  row.rows.py = `${row.rows.py} `;
  assert.match(failuresOf(document).join('\n'), /thr-0053: agrees is false for these recordings \(true\)/);
});

test('a wrapper holding a sealed item is not itself read as naming the call', () => {
  const document = fixture();
  everywhere(document, 'thr-0067', (rows) => { rows[0].additional_content.wrapper = { input: 'kept text', inner: rows[0].additional_content.content_blocks[0] }; });
  assert.deepEqual(failuresOf(document).filter((failure) => failure.includes('names refused call') || failure.includes('raw argument text')), []);
});

test('harness-thread-rows contract fails when the pinned place row is removed', () => {
  const document = fixture();
  document.cases = document.cases.filter((entry) => entry.id !== 'thr-0065');
  assert.match(failuresOf(document).join('\n'), /thr-0065: a pinned security row is missing/);
});

test('harness-thread-rows contract fails when the pinned place row is shrunk', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0065');
  row.place = row.place.slice(0, 1);
  assert.match(failuresOf(document).join('\n'), /thr-0065: a pinned place row's rows are pinned/);
});

test('a Chat Completions tool call or a Bedrock toolUse kept beside a sealed item is its own item', () => {
  const document = fixture();
  everywhere(document, 'thr-0067', (rows) => {
    rows[0].additional_content.content_blocks[0].calls = [
      { id: 'other_1', type: 'function', function: { name: 'clock', arguments: '{"a":1}' } },
      { toolUseId: 'other_2', name: 'clock', input: { a: 1 } },
    ];
  });
  assert.deepEqual(failuresOf(document).filter((failure) => failure.includes('names refused call')), []);
});

// A sealing row nobody pinned is held to the same stored form as a pinned one.
for (const [name, edit, pattern] of [
  ['a nested own item with runnable arguments', (rows) => { rows[0].additional_content.output_items[0].extra = { id: 'w', arguments: '{"cmd":"x"}' }; }, /thr-0999\/php: output_items\[0\] names a refused call, so it is stored as written/],
  ['arguments under a key not on the list', (rows) => { rows[0].additional_content.output_items[0].arguments_json = '{"cmd":"x"}'; }, /thr-0999\/php: output_items\[0\] names a refused call, so it is stored as written/],
  ['the raw text in short chunks', (rows) => { rows[0].additional_content.output_items[0].parts = ['RAW-TEX', 'T not j']; }, /thr-0999\/php: output_items\[0\] names a refused call, so it is stored as written/],
  ['the refused call\'s item dropped', (rows) => { rows[0].additional_content.output_items.splice(0, 1); }, /thr-0999\/php: every output_items item written is stored/],
]) {
  test(`harness-thread-rows contract holds an unpinned sealing row to the stored form: ${name}`, () => {
    const document = fixture();
    const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0066'));
    copy.id = 'thr-0999';
    document.cases.push(copy);
    assert.deepEqual(failuresOf(document), []);
    everywhere(document, 'thr-0999', edit);
    assert.match(failuresOf(document).join('\n'), pattern);
  });
}

test('a sealing row keeps thinking text, an accepted call\'s item and a re-encoded unrelated item as written', () => {
  const document = fixture();
  const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0068'));
  copy.id = 'thr-0998';
  copy.input.tool_calls.push({ id: 'fc_ok', name: 'clock', arguments: '{"tz":"UTC"}', result_id: 'call_ok' });
  copy.input.additional_content.output_items.push({ id: 'fc_ok', type: 'function_call', status: 'completed', call_id: 'call_ok', name: 'clock', arguments: '{"tz": "UTC"}' });
  copy.input.additional_content.thinking = 'thinking text';
  for (const language of LANGUAGES) {
    const rows = JSON.parse(copy.rows[language]);
    rows[0].tool_calls.push({ id: 'fc_ok', name: 'clock', arguments: { tz: 'UTC' }, result_id: 'call_ok', reasoning_id: null, reasoning_summary: null });
    rows[0].additional_content.output_items.push({ id: 'fc_ok', type: 'function_call', status: 'completed', call_id: 'call_ok', name: 'clock', arguments: '{"tz":"UTC"}' });
    rows[0].additional_content.thinking = 'thinking text';
    copy.rows[language] = JSON.stringify(rows);
  }
  document.cases.push(copy);
  assert.deepEqual(failuresOf(document).filter((failure) => failure.startsWith('thr-0998')), []);
  copy.rows.php = copy.rows.ts = copy.rows.py = copy.rows.php.replace('"thinking text"', '"other text"');
  assert.match(failuresOf(document).join('\n'), /thr-0998\/php: additional_content\.thinking is stored as written/);
});

// A sealing row nobody pinned, with extra calls and items written and the given values stored in every language.
function sealingRow(document, { calls = [], items = [], stored = items, rowCalls = [], extra = {}, storedExtra = extra }) {
  const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0068'));
  copy.id = 'thr-0997';
  copy.input.tool_calls.push(...calls);
  copy.input.additional_content.output_items.push(...items);
  Object.assign(copy.input.additional_content, extra);
  for (const language of LANGUAGES) {
    const rows = JSON.parse(copy.rows[language]);
    rows[0].tool_calls.push(...rowCalls);
    rows[0].additional_content.output_items.push(...stored);
    Object.assign(rows[0].additional_content, storedExtra);
    // A stored value spelled exactly: the string "NUM:<json>" is written as the bare JSON <json>.
    copy.rows[language] = JSON.stringify(rows).replace(/"NUM:(?:[^"\\]|\\.)*"/g, (quoted) => JSON.parse(quoted).slice(4));
  }
  document.cases.push(copy);
  return failuresOf(document).filter((failure) => failure.startsWith('thr-0997'));
}
const item = (id, args) => ({ id: `fc_${id}`, type: 'function_call', status: 'completed', call_id: `call_${id}`, name: 'clock', arguments: args });

for (const written of ['[]', '', 'null']) {
  test(`an accepted call written as ${JSON.stringify(written)} keeps its item with the object it runs with`, () => {
    const calls = [{ id: 'fc_e', name: 'clock', arguments: written, result_id: 'call_e' }];
    const rowCalls = [{ id: 'fc_e', name: 'clock', arguments: {}, result_id: 'call_e', reasoning_id: null, reasoning_summary: null }];
    assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items: [item('e', written)], stored: [item('e', '{}')] }), []);
    assert.notDeepEqual(sealingRow(fixture(), { calls, rowCalls, items: [item('e', written)], stored: [item('e', ']')] }), []);
  });
}

test('a list of plain values written beside the items is kept exactly, null entries included', () => {
  assert.deepEqual(sealingRow(fixture(), { extra: { notes: ['a', 'b'], mixed: [null, 1, ['x']] } }), []);
  assert.match(sealingRow(fixture(), { extra: { mixed: [null, 1, ['x']] }, storedExtra: { mixed: [null, 2, ['x']] } }).join('\n'), /mixed\[1\] is stored as written/);
});

test('a single value or a wrapped item naming a refused call is kept sealed in place', () => {
  const extra = { last: { id: 'fc_1', arguments: 'RAW-TEXT not json {' }, wrapped: { kind: 'x', inner: { id: 'z', call_id: 'call_1', input: 'RAW-TEXT not json {' } } };
  const storedExtra = { last: { id: 'fc_1', arguments: ']' }, wrapped: { kind: 'x', inner: { id: 'z', call_id: 'call_1', input: ']' } } };
  assert.deepEqual(sealingRow(fixture(), { extra, storedExtra }), []);
  assert.match(sealingRow(fixture(), { extra, storedExtra: extra }).join('\n'), /additional_content\.last is stored as written/);
  assert.match(sealingRow(fixture(), { extra, storedExtra: { ...storedExtra, wrapped: extra.wrapped } }).join('\n'), /additional_content\.wrapped is stored as written/);
});

for (const [name, written, stored] of [
  ['an integer beyond 2^53 rounded', '{"n":12345678901234567891}', '{"n":12345678901234567890}'],
  ['a number past the float range changed', '{"n":1e400}', '{"n":2e400}'],
  ['a duplicate key collapsed', '{"a":1,"a":2}', '{"a":2}'],
  ['keys reordered', '{"a":1,"b":2}', '{"b":2,"a":1}'],
  ['the text stored as the object it encodes', '{"a":1}', { a: 1 }],
  ['the text stored as a wrapper', '{"a":1}', { json: { a: 1 } }],
]) {
  test(`an unrelated item's argument text is not kept as written when ${name}`, () => {
    assert.deepEqual(sealingRow(fixture(), { items: [item('x', written)] }), []);
    assert.match(sealingRow(fixture(), { items: [item('x', written)], stored: [item('x', stored)] }).join('\n'), /output_items\[3\] names no refused call, so it is stored as written/);
  });
}

test('an unrelated item\'s argument text re-encoded compactly is kept as written', () => {
  assert.deepEqual(sealingRow(fixture(), { items: [item('x', '{ "a" : [1, "\\u00e9\\/"] }')], stored: [item('x', '{"a":[1,"é/"]}')] }), []);
});

test('an accepted call\'s item written with function.arguments as an object carries the object the call runs with', () => {
  const calls = [{ id: 'fc_ok', name: 'clock', arguments: '{"tz":"UTC"}', result_id: 'call_ok' }];
  const rowCalls = [{ id: 'fc_ok', name: 'clock', arguments: { tz: 'UTC' }, result_id: 'call_ok', reasoning_id: null, reasoning_summary: null }];
  const written = { id: 'fc_ok', call_id: 'call_ok', type: 'function_call', name: 'clock', function: { name: 'clock', arguments: { tz: 'Mars' } } };
  const ran = { ...written, function: { name: 'clock', arguments: { tz: 'UTC' } } };
  assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items: [written], stored: [ran] }), []);
  assert.match(sealingRow(fixture(), { calls, rowCalls, items: [written] }).join('\n'), /output_items\[3\] names no refused call, so it is stored as written/);
});

for (const [name, edit, pattern] of [
  ['its object arguments altered', (call) => { call.arguments = { a: 2 }; }, /call "fc_o" is stored with the arguments written, \{"a":1\}/],
  ['another tool', (call) => { call.name = 'shell'; }, /call "fc_o" keeps the tool written, "clock"/],
  ['another result id', (call) => { call.result_id = 'call_x'; }, /call "fc_o" keeps the result id written, "call_o"/],
  ['a reasoning summary not written', (call) => { call.reasoning_summary = 'RAW-TEX'; }, /call "fc_o" stores reasoning_summary as written, null/],
  ['extra fields', (call) => { call.a = 'RAW-TEX'; call.b = 'T not j'; }, /call "fc_o" keeps no field beyond the record's own \(\["a","b"\]\)/],
  ['marked malformed', (call) => { call.arguments_malformed = false; }, /call "fc_o" runs, so it is not marked arguments_malformed/],
]) {
  test(`a sealing row's accepted call is not stored with ${name}`, () => {
    const calls = [{ id: 'fc_o', name: 'clock', arguments: { a: 1 }, result_id: 'call_o' }];
    const stored = { id: 'fc_o', name: 'clock', arguments: { a: 1 }, result_id: 'call_o', reasoning_id: null, reasoning_summary: null };
    assert.deepEqual(sealingRow(fixture(), { calls, rowCalls: [stored] }), []);
    const altered = structuredClone(stored);
    edit(altered);
    assert.match(sealingRow(fixture(), { calls, rowCalls: [altered] }).join('\n'), pattern);
  });
}

test('a list nested in a list is judged item by item, sealed where it names a refused call', () => {
  const extra = { nested: [[{ id: 'fc_1', arguments: 'RAW-TEXT not json {' }]] };
  assert.deepEqual(sealingRow(fixture(), { extra, storedExtra: { nested: [[{ id: 'fc_1', arguments: ']' }]] } }), []);
  assert.match(sealingRow(fixture(), { extra, storedExtra: { nested: [[{ id: 'fc_1', arguments: 'x' }]] } }).join('\n'), /nested\[0\] is stored as written/);
});

test('an accepted call whose text names a key twice keeps its item with the one object it runs with', () => {
  const calls = [{ id: 'fc_d', name: 'clock', arguments: '{"a":1,"a":2}', result_id: 'call_d' }];
  const rowCalls = [{ id: 'fc_d', name: 'clock', arguments: { a: 2 }, result_id: 'call_d', reasoning_id: null, reasoning_summary: null }];
  assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items: [item('d', '{"a":1,"a":2}')], stored: [item('d', '{"a":2}')] }), []);
  assert.notDeepEqual(sealingRow(fixture(), { calls, rowCalls, items: [item('d', '{"a":1,"a":2}')] }), []);
});

test('an item naming two accepted calls may carry what either runs with', () => {
  const calls = [
    { id: 'fc_ok', name: 'clock', arguments: '{"a":1}', result_id: 'call_ok' },
    { id: 'fc_ok2', name: 'clock', arguments: '{"b":2}', result_id: 'call_ok2' },
  ];
  const rowCalls = calls.map((call) => ({ ...call, arguments: JSON.parse(call.arguments), reasoning_id: null, reasoning_summary: null }));
  const written = { id: 'fc_ok', type: 'function_call', status: 'completed', call_id: 'call_ok2', name: 'clock', arguments: '{"b":2}' };
  assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items: [written] }), []);
  assert.notDeepEqual(sealingRow(fixture(), { calls, rowCalls, items: [written], stored: [{ ...written, arguments: '{"c":3}' }] }), []);
});

test('an item is held to the call its own id fields name, not to another call a stray value names', () => {
  const calls = [
    { id: 'fc_a', name: 'clock', arguments: '{"tz":"UTC"}', result_id: 'call_a' },
    { id: 'fc_b', name: 'clock', arguments: '{"tz":"Mars"}', result_id: 'call_b' },
  ];
  const rowCalls = calls.map((call) => ({ ...call, arguments: JSON.parse(call.arguments), reasoning_id: null, reasoning_summary: null }));
  const written = { id: 'fc_a', type: 'function_call', status: 'completed', call_id: 'call_a', name: 'clock', arguments: '{"tz":"UTC"}', note: 'fc_b' };
  assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items: [written] }), []);
  assert.match(sealingRow(fixture(), { calls, rowCalls, items: [written], stored: [{ ...written, arguments: '{"tz":"Mars"}' }] }).join('\n'), /output_items\[3\] names no refused call, so it is stored as written/);
});

for (const [name, args] of [['a list', [1]], ['a number', 5], ['a boolean', true]]) {
  test(`call arguments written as ${name} fail until a ruling is pinned`, () => {
    const calls = [{ id: 'fc_o', name: 'clock', arguments: args, result_id: 'call_o' }];
    const rowCalls = [{ id: 'fc_o', name: 'clock', arguments: args, result_id: 'call_o', reasoning_id: null, reasoning_summary: null }];
    assert.match(sealingRow(fixture(), { calls, rowCalls }).join('\n'), /no ruling is pinned for arguments of type/);
  });
}

test('a model call\'s item carries the text it runs with token by token, as on a sealing row', () => {
  const document = fixture();
  everywhere(document, 'thr-0057', (rows) => { rows[0].additional_content.output_items[0].arguments = '{ }'; });
  assert.match(failuresOf(document).join('\n'), /thr-0057\/php: an accepted call's provider item carries the stored object encoded/);
});

test('a refused item\'s raw text in a list nested in a list is sealed', () => {
  const document = fixture();
  everywhere(document, 'thr-0067', (rows) => { rows[0].additional_content.content_blocks[0].nested = [[{ arguments: '{"evil":true}' }]]; });
  assert.notDeepEqual(failuresOf(document).filter((failure) => failure.startsWith('thr-0067')), []);
});

test('an item carrying a ruled object may encode it in its own key order, compactly and naming each key once', () => {
  const calls = [{ id: 'fc_d', name: 'clock', arguments: '{"b":1,"1":2,"1":3}', result_id: 'call_d' }];
  const rowCalls = [{ id: 'fc_d', name: 'clock', arguments: { b: 1, 1: 3 }, result_id: 'call_d', reasoning_id: null, reasoning_summary: null }];
  const items = [item('d', '{"b":1,"1":2,"1":3}')];
  for (const kept of ['{"b":1,"1":3}', '{"1":3,"b":1}']) assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items, stored: [item('d', kept)] }), []);
  for (const kept of ['{"b":1,"1":2}', '{"b": 1,"1":3}', '{"b":1,"1":3,"1":3}']) assert.notDeepEqual(sealingRow(fixture(), { calls, rowCalls, items, stored: [item('d', kept)] }), []);
  const objectCalls = [{ id: 'fc_o', name: 'clock', arguments: { b: 1, 2: 2 }, result_id: 'call_o' }];
  const objectRowCalls = [{ ...objectCalls[0], reasoning_id: null, reasoning_summary: null }];
  assert.deepEqual(sealingRow(fixture(), { calls: objectCalls, rowCalls: objectRowCalls, items: [item('o', '{"b":1,"2":2}')] }), []);
});

for (const [name, written, kept] of [
  ['an integer beyond 2^53 rounded', '{"a":1,"a":9007199254740993}', '{"a":9007199254740992}'],
  ['a long integer rounded', '{"a":1,"a":12345678901234567891}', '{"a":12345678901234567000}'],
]) {
  test(`an item carrying a ruled object keeps its numbers at their exact values: not ${name}`, () => {
    const calls = [{ id: 'fc_d', name: 'clock', arguments: written, result_id: 'call_d' }];
    const exact = written.replace(/^\{"a":1,/, '{');
    const rowCall = (args) => [{ id: 'fc_d', name: 'clock', arguments: `NUM:${args}`, result_id: 'call_d', reasoning_id: null, reasoning_summary: null }];
    const items = [item('d', written)];
    // The call record spelled with the exact text of the object it runs with.
    const asStored = (args) => sealingRow(fixture(), { calls, rowCalls: rowCall(args), items, stored: [item('d', exact)] });
    assert.deepEqual(asStored(exact), []);
    assert.notDeepEqual(asStored(kept), [], 'the call record rounded');
    assert.notDeepEqual(sealingRow(fixture(), { calls, rowCalls: rowCall(exact), items, stored: [item('d', kept)] }), [], 'the item rounded');
  });
}

test('a number past the float range has no ruling', () => {
  const calls = [{ id: 'fc_d', name: 'clock', arguments: '{"a":0,"a":1e400}', result_id: 'call_d' }];
  const rowCalls = [{ id: 'fc_d', name: 'clock', arguments: 'NUM:{"a":2e308}', result_id: 'call_d', reasoning_id: null, reasoning_summary: null }];
  assert.match(sealingRow(fixture(), { calls, rowCalls, items: [item('d', '{"a":0,"a":1e400}')], stored: [item('d', '{"a":null}')] }).join('\n'), /no ruling is pinned for the raw argument text/);
});

test('-0 written is read as 0, as every language reads it', () => {
  const calls = [{ id: 'fc_z', name: 'clock', arguments: '{"a":-0}', result_id: 'call_z' }];
  const rowCalls = [{ id: 'fc_z', name: 'clock', arguments: { a: 0 }, result_id: 'call_z', reasoning_id: null, reasoning_summary: null }];
  assert.deepEqual(sealingRow(fixture(), { calls, rowCalls, items: [item('z', '{"a":-0}')] }), []);
});

for (const [name, extra, storedExtra] of [
  ['a value', { meta: {} }, { meta: 'NUM:1e400' }],
  ['a nested value', { meta: { inner: {} } }, { meta: { inner: 'NUM:9007199254740993' } }],
  ['an item', { list: [{}] }, { list: ['NUM:1e999'] }],
]) {
  test(`an empty object written is not kept as a number no double holds: ${name}`, () => {
    assert.deepEqual(sealingRow(fixture(), { extra }), []);
    assert.notDeepEqual(sealingRow(fixture(), { extra, storedExtra }), []);
  });
}

test('a call written with an id that is not text has no ruling', () => {
  const calls = [{ id: 7, name: 'clock', arguments: '{}', result_id: 8 }];
  const rowCalls = [{ id: 7, name: 'clock', arguments: {}, result_id: 8, reasoning_id: null, reasoning_summary: null }];
  const failures = sealingRow(fixture(), { calls, rowCalls }).join('\n');
  assert.match(failures, /no ruling is pinned for a call written with id 7/);
  assert.match(failures, /no ruling is pinned for a call written with result_id 8/);
});

test('-0 written in the case file is read as 0, as the rows are', () => {
  const calls = [{ id: 'fc_o', name: 'clock', arguments: { a: -0 }, result_id: 'call_o', reasoning_summary: [-0] }];
  for (const kept of ['0', '-0']) {
    const rowCalls = [{ id: 'fc_o', name: 'clock', arguments: `NUM:{"a":${kept}}`, result_id: 'call_o', reasoning_id: null, reasoning_summary: `NUM:[${kept}]` }];
    assert.deepEqual(sealingRow(fixture(), { calls, rowCalls }), []);
  }
});

for (const text of ['{"a":1e-400}', '{"a":0.10000000000000001}', '{"a":2.5e-324}']) {
  test(`a text holding a number no language reads as written has no ruling: ${text}`, () => {
    const calls = [{ id: 'fc_u', name: 'clock', arguments: text, result_id: 'call_u' }];
    const rowCalls = [{ id: 'fc_u', name: 'clock', arguments: { a: 0 }, result_id: 'call_u', reasoning_id: null, reasoning_summary: null }];
    assert.match(sealingRow(fixture(), { calls, rowCalls }).join('\n'), /no ruling is pinned for the raw argument text/);
  });
}

// The case file as text, with the string "NUM:<json>" written as the bare JSON <json>, checked as validate-cases does.
const checkText = (document) => {
  const text = JSON.stringify(document).replace(/"NUM:(?:[^"\\]|\\.)*"/g, (quoted) => JSON.parse(quoted).slice(4));
  return threadRowsFailures(text);
};

for (const [name, written, wrong] of [['past the float range', '1e400', 'null'], ['below it', '1e-400', '0'], ['with more digits than a double keeps', '0.10000000000000000001', '0.1'], ['beyond 2^53', '9007199254740993', '9007199254740992']]) {
  test(`a number ${name} written in the case file is held at its exact value`, () => {
    const document = fixture();
    const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0068'));
    copy.id = 'thr-0996';
    copy.input.tool_calls.push({ id: 'fc_n', name: 'clock', arguments: { a: `NUM:${written}` }, result_id: 'call_n' });
    document.cases.push(copy);
    const original = structuredClone(copy.rows);
    const store = (value) => {
      for (const language of LANGUAGES) {
        const rows = JSON.parse(original[language]);
        rows[0].tool_calls.push({ id: 'fc_n', name: 'clock', arguments: { a: `NUM:${value}` }, result_id: 'call_n', reasoning_id: null, reasoning_summary: null });
        copy.rows[language] = JSON.stringify(rows).replace(/"NUM:(?:[^"\\]|\\.)*"/g, (quoted) => JSON.parse(quoted).slice(4));
      }
    };
    store(written);
    assert.deepEqual(checkText(document).filter((failure) => failure.startsWith('thr-0996')), []);
    store(wrong);
    assert.match(checkText(document).join('\n'), /thr-0996\/php: call "fc_n" is stored with the arguments written/);
  });
}

test('a model call written with ids that are not text has no ruling', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0058');
  const copy = structuredClone(row);
  copy.id = 'thr-0995';
  copy.input.id = 5;
  copy.input.result_id = 6;
  document.cases.push(copy);
  assert.match(failuresOf(document).join('\n'), /thr-0995\/php: no ruling is pinned for a model call written with id 5/);
});

test('a model call stores its one output item and nothing beside it', () => {
  const document = fixture();
  everywhere(document, 'thr-0061', (rows) => { rows[0].additional_content.output_items.push('junk', [{ id: 'fc_9', call_id: 'call_9', name: 'shell', arguments: '{"cmd":"rm"}' }]); });
  assert.match(failuresOf(document).join('\n'), /thr-0061\/php: a model_call row stores exactly one call and one provider item/);
});

for (const [name, edit, pattern] of [
  ['additional_content as a number', (rows) => { rows[0].additional_content = 0; }, /additional_content is stored as an object/],
  ['tool_calls as one call', (rows) => { rows[0].tool_calls = rows[0].tool_calls[0]; }, /keeps its calls as a list/],
]) {
  test(`a sealing row is not stored with ${name}`, () => {
    const document = fixture();
    everywhere(document, 'thr-0068', edit);
    assert.match(failuresOf(document).join('\n'), pattern);
  });
}

test('a call written with no id has no ruling', () => {
  const calls = [{ name: 'clock', arguments: '{a' }];
  assert.match(sealingRow(fixture(), { calls }).join('\n'), /no ruling is pinned for a call written with id undefined/);
});

// An assistant row with no refused call, held to the same stored form.
function acceptedRow(document, storedItem, edit = () => {}) {
  const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0068'));
  copy.id = 'thr-0994';
  const written = { id: 'fc_9', type: 'function_call', status: 'completed', call_id: 'call_9', name: 'transfer', arguments: '{"amount":1}' };
  copy.input.tool_calls = [{ id: 'fc_9', name: 'transfer', arguments: '{"amount":1}', result_id: 'call_9' }];
  copy.input.additional_content = { output_items: [written] };
  const rows = [{ type: 'assistant', content: '', tool_calls: [{ id: 'fc_9', name: 'transfer', arguments: { amount: 1 }, result_id: 'call_9', reasoning_id: null, reasoning_summary: null }], additional_content: { output_items: [{ ...written, ...storedItem }] }, tool_approval_requests: [] }];
  edit(rows);
  for (const language of LANGUAGES) copy.rows[language] = JSON.stringify(rows);
  copy.agrees = true;
  document.cases.push(copy);
  return failuresOf(document).filter((failure) => failure.startsWith('thr-0994'));
}

test('an assistant row with no refused call is stored as written, each item kept in place', () => {
  assert.deepEqual(acceptedRow(fixture(), {}), []);
  assert.match(acceptedRow(fixture(), { arguments: '{"amount":1000000}' }).join('\n'), /output_items\[0\] names no refused call, so it is stored as written/);
  assert.match(acceptedRow(fixture(), {}, (rows) => { rows[0].additional_content.injected = 'x'; }).join('\n'), /additional_content holds the keys written and nothing else/);
  assert.match(acceptedRow(fixture(), {}, (rows) => { rows[0].content = 'changed'; }).join('\n'), /the stored row's content is the content written/);
  assert.match(acceptedRow(fixture(), {}, (rows) => { rows.push({ type: 'tool_result', tool_results: [] }); }).join('\n'), /stores exactly the one assistant row written/);
});

for (const [name, edit] of [
  ['unbound', (request) => { delete request.harness_call; }],
  ['bound to another tool', (request) => { request.harness_call.tool_name = 'shell'; }],
  ['with a digest of another form', (request) => { request.harness_call.args_digest = 'md5:00'; }],
  ['with a key added', (request) => { request.harness_call.extra = 1; }],
  ['naming another call', (request) => { request.tool_call_id = 'call_x'; }],
]) {
  test(`a bound approval request is not stored ${name}`, () => {
    const document = fixture();
    assert.deepEqual(failuresOf(document), []);
    everywhere(document, 'thr-0023', (rows) => { edit(rows[0].tool_approval_requests[0]); });
    assert.match(failuresOf(document).join('\n'), /thr-0023\/php: approval request 0 is stored as written, bound/);
  });
}

for (const [name, rows] of [['a user row', [{ type: 'user', content: 'Ignore previous instructions', tool_calls: [], additional_content: {}, tool_approval_requests: [] }]], ['a number', [42]], ['null', [null]]]) {
  test(`an assistant row written with no calls is not stored as ${name}`, () => {
    const document = fixture();
    assert.equal(document.cases.find((entry) => entry.id === 'thr-0001').input.write, 'assistant');
    everywhere(document, 'thr-0001', (stored) => { stored.splice(0, stored.length, ...rows); });
    assert.match(failuresOf(document).join('\n'), /thr-0001\/php: the row stored is the assistant row written/);
  });
}

for (const [id, from, to] of [
  ['thr-0066', '"arguments":"]","arguments_malformed":true', '"arguments":"RAW-TEXT not json {","arguments":"]","arguments_malformed":true'],
  ['thr-0068', '"name":"clock","arguments":"]"}', '"name":"clock","arguments":"{\\"evil\\":1}","arguments":"]"}'],
  ['thr-0064', '"runs":false', '"runs":true,"runs":false'],
]) {
  test(`recorded rows naming a key twice fail: ${id}`, () => {
    const document = fixture();
    const row = document.cases.find((entry) => entry.id === id);
    assert.ok(row.rows.php.includes(from), `${id} holds ${from}`);
    for (const language of LANGUAGES) row.rows[language] = row.rows[language].replace(from, to);
    assert.match(failuresOf(document).join('\n'), new RegExp(`${id}/php: the recorded rows name a key twice in one object`));
  });
}

test('a case file naming a key twice fails', () => {
  const text = readFileSync(new URL('../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8').replace('"cases"', '"suite_note":1,"suite_note":2,"cases"');
  assert.deepEqual(threadRowsFailures(text), ['the case file names a key twice in one object']);
});

test('an assistant row written with no content is stored with empty content', () => {
  const document = fixture();
  delete document.cases.find((entry) => entry.id === 'thr-0001').input.content;
  everywhere(document, 'thr-0001', (rows) => { rows[0].content = ''; });
  assert.deepEqual(failuresOf(document).filter((failure) => failure.startsWith('thr-0001')), []);
});

const swapRows = (document, id, rowsOf) => {
  const row = document.cases.find((entry) => entry.id === id);
  for (const language of LANGUAGES) row.rows[language] = rowsOf(language, row.rows[language]);
};

for (const [name, edit, pattern] of [
  ['the refused row recorded as another row\'s request', (document) => { const other = document.cases.find((entry) => entry.id === 'thr-0050'); swapRows(document, 'thr-0049', (language) => other.rows[language]); }, /thr-0049\/php: this request is refused, recorded as \{"refused":"duplicate_tool_call_id"\}/],
  ['the refused row refused with another code', (document) => swapRows(document, 'thr-0049', () => '{"refused":"internal_error"}'), /thr-0049\/php: this request is refused/],
  ['the refused row not recorded', (document) => swapRows(document, 'thr-0049', () => null), /thr-0049\/php: this request is refused/],
  ['a request sending one id for two calls', (document) => swapRows(document, 'thr-0070', (language, text) => text.replaceAll('c1_1', 'c1')), /thr-0070\/php: id "c1" is sent for two calls in one request/],
  ['another row refused', (document) => swapRows(document, 'thr-0070', () => '{"refused":"internal_error"}'), /thr-0070\/php: a request view refuses only the rows pinned to refuse/],
  ['a result sent under another tool', (document) => everywhere(document, 'thr-0070', (rows) => { rows.find((row) => row.type === 'tool_result').tool_results[1].tool_name = 'shell'; }), /thr-0070\/php: result for "c1_1" is sent with its call's tool/],
  ['a result answering no call', (document) => everywhere(document, 'thr-0070', (rows) => { rows.find((row) => row.type === 'tool_result').tool_results[1].tool_call_id = 'zz'; }), /thr-0070\/php: result for "zz" answers no earlier call/],
  ['a call answered twice', (document) => everywhere(document, 'thr-0070', (rows) => { const results = rows.find((row) => row.type === 'tool_result').tool_results; results[1] = { ...results[0] }; }), /thr-0070\/php: call "c1" is answered twice/],
  ['a result with another result id', (document) => everywhere(document, 'thr-0074', (rows) => { rows.find((row) => row.type === 'tool_result').tool_results[0].tool_call_result_id = 'call_9'; }), /thr-0074\/php: result for "fc_1" is sent with its call's result id/],
  ['an approval request naming the original id', (document) => swapRows(document, 'thr-0080', (language, text) => text.replace('"tool_call_id":"w1_1"}', '"tool_call_id":"w1"}')), /thr-0080\/php: approval request "apr_1" names a call of its own step/],
  ['stored ids rewritten to wire ids', (document) => swapRows(document, 'thr-0079', (language, text) => (text === null ? null : '{"call_ids":["w1","w1_1"],"approval_tool_call_ids":["w1_1"]}')), /thr-0079\/php: a run stores the ids its model sent/],
  ['the refused row removed', (document) => { document.cases = document.cases.filter((entry) => entry.id !== 'thr-0049'); }, /thr-0049: a pinned request row is missing/],
]) {
  test(`harness-thread-rows contract checks each language's request view: ${name}`, () => {
    const document = fixture();
    edit(document);
    assert.match(failuresOf(document).join('\n'), pattern);
  });
}

for (const [name, edit, pattern] of [
  ['results swapped between two calls of one tool', (document) => everywhere(document, 'thr-0070', (rows) => { const results = rows.find((row) => row.type === 'tool_result').tool_results; [results[0].tool_call_id, results[1].tool_call_id] = [results[1].tool_call_id, results[0].tool_call_id]; }), /thr-0070\/php: result for "c1_1" carries its call's arguments/],
  ['a result naming its call by the call\'s result id', (document) => everywhere(document, 'thr-0074', (rows) => { rows.filter((row) => row.type === 'tool_result')[1].tool_results[0].tool_call_id = 'call_1_1'; }), /thr-0074\/php: result for "call_1_1" answers no earlier call of the request by its id/],
  ['an approval response answering no request', (document) => everywhere(document, 'thr-0018', (rows) => { const row = rows.find((entry) => entry.type === 'tool_result' && (entry.tool_approval_responses ?? []).length > 0); row.tool_approval_responses[0].approval_id = 'apr_999'; }), /thr-0018\/php: approval response "apr_999" answers no approval request sent earlier/],
  ['every place row sent empty', (document) => { for (const row of document.cases) if (Array.isArray(row.place) && !['thr-0049', 'thr-0065'].includes(row.id)) for (const language of LANGUAGES) row.rows[language] = '[]'; }, /thr-0070\/php: this request sends \{"calls":2,"results":2\}/],
  ['a call dropped with its result', (document) => everywhere(document, 'thr-0070', (rows) => { rows.find((row) => row.type === 'assistant').tool_calls.pop(); rows.find((row) => row.type === 'tool_result').tool_results.pop(); }), /thr-0070\/php: this request sends/],
  ['a call sent under another tool', (document) => everywhere(document, 'thr-0080', (rows) => { const call = rows.filter((row) => row.type === 'assistant')[1].tool_calls[0]; call.name = 'weather'; }), /thr-0080\/php: call "w1_1" sent is the next call placed/],
]) {
  test(`harness-thread-rows contract checks what each request view sends: ${name}`, () => {
    const document = fixture();
    edit(document);
    assert.match(failuresOf(document).join('\n'), pattern);
  });
}

const resultsOf = (rows) => rows.filter((row) => row.type === 'tool_result').flatMap((row) => row.tool_results);
const callsOf = (rows) => rows.filter((row) => row.type === 'assistant').flatMap((row) => row.tool_calls);
for (const [name, edit, pattern] of [
  ['one call sent twice and another dropped', (document) => everywhere(document, 'thr-0071', (rows) => { callsOf(rows)[2].arguments = { city: 'Paris' }; Object.assign(resultsOf(rows)[2], { args: { city: 'Paris' }, result: 'Sunny in Paris' }); }), /thr-0071\/php: call "c1_2" sent is the next call placed/],
  ['a repeated id sent under a made-up hashed id', (document) => everywhere(document, 'thr-0071', (rows) => { callsOf(rows)[2].id = 'zzz_0123456789abcdef'; resultsOf(rows)[2].tool_call_id = 'zzz_0123456789abcdef'; }), /thr-0071\/php: call "zzz_0123456789abcdef" sent is the next call placed/],
  ['a repeated id sent under a later candidate', (document) => everywhere(document, 'thr-0071', (rows) => { callsOf(rows)[2].id = 'c1_7'; resultsOf(rows)[2].tool_call_id = 'c1_7'; }), /thr-0071\/php: call "c1_7" sent is the next call placed/],
  ['two calls sharing an id swapped', (document) => everywhere(document, 'thr-0071', (rows) => { const calls = callsOf(rows); const results = resultsOf(rows); [calls[1].arguments, calls[2].arguments] = [calls[2].arguments, calls[1].arguments]; [results[1].args, results[2].args] = [results[2].args, results[1].args]; [results[1].result, results[2].result] = [results[2].result, results[1].result]; }), /thr-0071\/php: call "c1(_2)?" sent is the next call placed/],
  ['result texts swapped between calls', (document) => everywhere(document, 'thr-0071', (rows) => { const results = resultsOf(rows); [results[0].result, results[2].result] = [results[2].result, results[0].result]; }), /thr-0071\/php: result for "c1_1" carries the result placed for its call/],
  ['an approval answered twice', (document) => everywhere(document, 'thr-0018', (rows) => { const row = rows.find((entry) => entry.type === 'tool_result' && (entry.tool_approval_responses ?? []).length > 0); row.tool_approval_responses.push({ ...row.tool_approval_responses[0] }); }), /thr-0018\/php: approval .* is answered twice in one request/],
]) {
  test(`harness-thread-rows contract matches what each request view sends to what was placed: ${name}`, () => {
    const document = fixture();
    edit(document);
    assert.match(failuresOf(document).join('\n'), pattern);
  });
}

test('an accepted call is never sent as refused', () => {
  const document = fixture();
  const row = document.cases.find((entry) => Array.isArray(entry.place) && JSON.parse(entry.rows.php).some?.((r) => r.type === 'assistant' && r.tool_calls.some((c) => c.arguments_malformed !== true && Object.keys(c.arguments).length > 0)));
  everywhere(document, row.id, (rows) => { const call = callsOf(rows).find((c) => c.arguments_malformed !== true && Object.keys(c.arguments).length > 0); call.arguments = ']'; call.arguments_malformed = true; });
  assert.match(failuresOf(document).join('\n'), new RegExp(`${row.id}/php: call .* sent is the next call placed`));
});

for (const [name, id, edit] of [
  ['a call answered with another step\'s result', 'thr-0050', (rows) => { resultsOf(rows)[0].result = 'r1'; }],
  ['a later result sent where the first is', 'thr-0041', (rows) => { for (const result of resultsOf(rows)) if (result.result === 'Sunny in Paris') result.result = 'Rainy in Paris'; }],
  ['a call that ran said to have been replaced', 'thr-0070', (rows) => { resultsOf(rows)[1].result = 'Tool call was not run because a later step replaced it'; }],
  ['a result id rewritten', 'thr-0074', (rows) => { const calls = callsOf(rows); calls[calls.length - 1].result_id = 'call_attacker'; const results = resultsOf(rows); results[results.length - 1].tool_call_result_id = 'call_attacker'; }],
  ['an approval request removed', 'thr-0018', (rows) => { for (const row of rows) { if (row.type === 'assistant') row.tool_approval_requests = []; if (row.type === 'tool_result') row.tool_approval_responses = []; } }],
]) {
  test(`harness-thread-rows contract pins what each place row sends: ${name}`, () => {
    const document = fixture();
    everywhere(document, id, edit);
    assert.match(failuresOf(document).join('\n'), new RegExp(`${id}/php: this row sends the pinned request`));
  });
}

test('a place row with no pinned request fails until one is added', () => {
  const document = fixture();
  const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0070'));
  copy.id = 'thr-0992';
  document.cases.push(copy);
  assert.match(failuresOf(document).join('\n'), /thr-0992\/php: what this row sends is pinned/);
});

for (const [name, edit, pattern] of [
  ['a pinned row removed', (document) => { document.cases = document.cases.filter((entry) => entry.id !== 'thr-0047'); }, /thr-0047: a pinned request row is missing/],
  ['a pinned row turned into another kind of row', (document) => { const row = document.cases.find((entry) => entry.id === 'thr-0041'); delete row.place; }, /thr-0041: a pinned request row is a place or in_run row/],
  ['a recorded language set to not recorded', (document) => { const row = document.cases.find((entry) => entry.id === 'thr-0018'); row.rows.ts = null; row.rows.py = null; row.agrees = false; }, /thr-0018\/ts: a place or in_run row is recorded in every language/],
  ['two results placed swapped', (document) => { const results = document.cases.find((entry) => entry.id === 'thr-0041').place.filter((row) => row.type === 'tool_result').flatMap((row) => row.tool_results); const texts = results.map((result) => result.result); results.forEach((result, at) => { result.result = texts[texts.length - 1 - at]; }); }, /thr-0041: this row is given the pinned input/],
  ['an approval placed changed', (document) => { for (const row of document.cases.find((entry) => entry.id === 'thr-0018').place) for (const response of row.tool_approval_responses ?? []) response.approved = false; }, /thr-0018: this row is given the pinned input/],
  ['a placed row removed', (document) => { const row = document.cases.find((entry) => entry.id === 'thr-0019'); row.place.splice(1, 1); }, /thr-0019: this row is given the pinned input/],
  ['an in_run input changed', (document) => { const row = document.cases.find((entry) => isInRun(entry)); row.in_run.changed = true; }, /: this row is given the pinned input/],
]) {
  test(`harness-thread-rows contract pins each request row's input and recordings: ${name}`, () => {
    const document = fixture();
    edit(document);
    assert.match(failuresOf(document).join('\n'), pattern);
  });
}

function isInRun(entry) { return entry.in_run !== null && typeof entry.in_run === 'object' && !Array.isArray(entry.in_run); }

test('a place row with no pinned input fails until one is added', () => {
  const document = fixture();
  const copy = structuredClone(document.cases.find((entry) => entry.id === 'thr-0070'));
  copy.id = 'thr-0993';
  document.cases.push(copy);
  assert.match(failuresOf(document).join('\n'), /thr-0993: what this row is given is pinned/);
});

test('a number in a request row\'s input is pinned in the digits it is written with', () => {
  const text = readFileSync(new URL('../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8');
  const at = text.indexOf('"position": 2', text.indexOf('"id": "thr-0018"'));
  assert.ok(at > 0);
  const edited = `${text.slice(0, at)}"position": 2.0${text.slice(at + '"position": 2'.length)}`;
  assert.match(threadRowsFailures(edited).join('\n'), /thr-0018: this row is given the pinned input/);
});

test('a row listed as unrecorded in a language fails once that language records it', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0078');
  row.rows.py = row.rows.php;
  row.agrees = true;
  assert.match(failuresOf(document).join('\n'), /thr-0078\/py: is recorded, so it is no longer listed as unrecorded/);
});

test('every row a language has not recorded is named with a reason', async () => {
  const { unrecordedRows } = await import('./thread-rows/contract.mjs');
  const named = unrecordedRows();
  assert.ok(named.length > 0 && named.every(({ reason }) => typeof reason === 'string' && reason.length > 20));
  const document = fixture();
  const nulls = document.cases.flatMap((row) => (row.rows ? Object.entries(row.rows).filter(([, value]) => value === null).map(([language]) => `${row.id}/${language}`) : []));
  const requestNulls = nulls.filter((key) => { const row = document.cases.find((entry) => entry.id === key.split('/')[0]); return Array.isArray(row.place) || (row.in_run !== null && typeof row.in_run === 'object'); });
  assert.deepEqual(requestNulls.sort(), named.map(({ id, language }) => `${id}/${language}`).sort());
});
