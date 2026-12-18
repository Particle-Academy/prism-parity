import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { threadRowsFailures } from './thread-rows/contract.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../suites/harness-thread-rows/cases.json', import.meta.url), 'utf8'));
const LANGUAGES = ['php', 'ts', 'py'];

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
  assert.deepEqual(threadRowsFailures(fixture()), []);
});

for (const [name, id, edit, pattern] of [
  ['a refused model call that runs', 'thr-0064', (rows) => { rows[1].runs = true; }, /thr-0064\/php: a call stored refused must not run/],
  ['a refused model call that runs with an object', 'thr-0064', (rows) => { rows[1].runs_with = {}; }, /thr-0064\/php: a call stored refused runs with nothing/],
  ['a refused model call whose item keeps the raw text', 'thr-0064', (rows) => { rows[0].additional_content.output_items[0].arguments = '[1]'; }, /thr-0064\/php: a refused call's provider item carries "\]"/],
  ['an accepted model call that runs with something else', 'thr-0057', (rows) => { rows[1].runs_with = { x: 1 }; }, /thr-0057\/php: an accepted call runs with exactly what is stored/],
  ['an accepted model call stored as a list', 'thr-0060', (rows) => { rows[0].tool_calls[0].arguments = []; rows[1].runs_with = []; }, /thr-0060\/php: an accepted call is stored as the object it runs with/],
  ['an accepted model call that does not run', 'thr-0061', (rows) => { rows[1].runs = false; }, /thr-0061\/php: a call stored accepted runs/],
  ['an accepted model call whose item carries other arguments', 'thr-0061', (rows) => { rows[0].additional_content.output_items[0].arguments = '{"x":1}'; }, /thr-0061\/php: an accepted call's provider item carries the stored object encoded/],
  ['a malformed call stored raw and unflagged', 'thr-0066', (rows) => { rows[0].tool_calls[0].arguments = 'RAW-TEXT not json {'; delete rows[0].tool_calls[0].arguments_malformed; }, /thr-0066\/php: call "fc_1" has argument text that is not JSON, so it is stored "\]"/],
  ['a relabelled item keeping the raw input', 'thr-0066', (rows) => { rows[0].additional_content.output_items[0].input = 'RAW-TEXT not json {'; }, /thr-0066\/php: item "fc_1" names refused call "fc_1", so its input is "\]"[\s\S]*the raw argument text of refused call "fc_1" is stored/],
  ['a nested function.arguments left raw', 'thr-0067', (rows) => { rows[0].additional_content.content_blocks[0].function.arguments = 'RAW-TEXT not json {'; }, /thr-0067\/php: item "toolu_1" names refused call "toolu_1", so its function\.arguments is "\]"/],
  ['a block naming the call by its result id left unsealed', 'thr-0069', (rows) => { rows[0].additional_content.content_blocks[0].input = { q: 'RAW-TEXT crossed' }; }, /thr-0069\/php: item "r1" names refused call "c1", so its input is "\]"[\s\S]*thr-0069\/php: the raw argument text of refused call "c1" is stored \("RAW-TEXT crossed"\)/],
]) {
  test(`harness-thread-rows contract rejects ${name}, even when every language agrees`, () => {
    const document = fixture();
    everywhere(document, id, edit);
    const failures = threadRowsFailures(document);
    assert.match(failures.join('\n'), pattern);
    for (const language of LANGUAGES) assert.ok(failures.some((failure) => failure.startsWith(`${id}/${language}:`)), `${language} is judged on its own rows`);
  });
}

test('a custom tool item that names another call is kept as written', () => {
  const document = fixture();
  const row = document.cases.find((entry) => entry.id === 'thr-0066');
  const php = JSON.parse(row.rows.php);
  assert.equal(php[0].additional_content.output_items[1].input, 'free text kept { [ as written');
  assert.deepEqual(threadRowsFailures(document), []);
});
