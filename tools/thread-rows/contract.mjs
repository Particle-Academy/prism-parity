import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// What harness-thread-rows asserts on OUTPUT, in every language's recorded
// rows, whatever the languages agree on. Agreement alone cannot catch a defect
// all three share, so the security properties of the stored-as-what-ran and
// sealing rows are checked here on each recording by itself:
//
// - a model call (`input.write` model_call) runs exactly when it is not stored
//   refused ("]" with arguments_malformed: true); a refused call runs with
//   nothing; an accepted call is stored as a JSON object and runs with exactly
//   that object; its provider item carries "]" when refused, and otherwise the
//   stored object encoded;
// - which raw argument texts core refuses is pinned HERE, from the ruling, not
//   read from the row's own marker: " ", "\"\"" and "[1]" are refused; "",
//   "null", "[]", "{}" and "0" run with {} ("0" until core refuses it in a
//   later minor); a JSON object runs with itself; text that is not JSON at all
//   never runs; any other text has no ruling here and fails until one is added;
// - a refused call's raw argument text is stored nowhere: every provider item
//   naming the call (by its id or its result id) carries "]" in every argument
//   field (an item, in any row, names the call when any string value in it
//   outside its argument fields is one of the call's identities), and no
//   stored string or object key contains the raw text, or any eight characters
//   of it in a row (a raw text under three characters is covered by the
//   sealing check alone);
// - a model_call row stores exactly one call and one item; a written step's
//   calls are matched to the stored ones by id, and argument text written as
//   a string is ruled like a model's;
// - a model_call row's stored call and provider item are the call written, by
//   identity: the call's id and result id, and the item's id and call_id;
// - an item is any object at any depth under additional_content, so an item
//   nested in a block or kept under another key is sealed like a top-level one;
// - the security rows are pinned by id with their kind and their whole input
//   (a model call's id, result id, tool and raw text; a sealing row's calls and
//   provider items): removing, relabelling or emptying one fails. On a sealing
//   row every provider item written is stored in place (same id, call_id and
//   type), an item that names no refused call is kept exactly as written, and a
//   refused call keeps no field beyond the stored record's own;
// - a model_call row's call and item carry the tool written, the item is the
//   one output item with only an output item's own keys, and carries its
//   arguments in `arguments` alone; a call's reasoning fields stay null when
//   none was written;
// - every assistant row written with a call core refuses (a sealing row,
//   pinned or not) stores exactly the one assistant row written, with the
//   additional_content keys written and nothing else; every item written is
//   stored in its place; an item naming no refused call is stored as written
//   (argument text compared as the JSON it encodes), a value that is not a
//   list of items is stored exactly as written, and an item naming a refused
//   call is stored exactly as written with every argument field, at any
//   depth, "]" and nothing added;
// - beyond that, any item anywhere in a row that names a refused call carries
//   "]" in every argument field (a nested object without an id of its own is
//   part of its parent; one with an id and an argument field is an item
//   judged by itself);
// - the place row thr-0065 is pinned whole, and every language's rows for it
//   are pinned whole too: each call id sent in one call, with the object it
//   runs with, and answered by one result;
// - a model_call row's stored row has a stored row's keys only (an assistant
//   row, no content, no approval requests) and core's decision is
//   { runs, runs_with } alone; its item is a completed function_call; a
//   refused written call keeps its result id;
// - `agrees` is true exactly when all three languages recorded the same rows,
//   and a row a language did not record (null) never agrees;
// - every language has a recorded value for these rows: a null slot is not
//   recorded, and fails rather than skipping the checks.
const SEALED = ']';
const LANGUAGES = ['php', 'ts', 'py'];
const ARGUMENT_FIELDS = ['arguments', 'input', 'partial_json', 'args', 'parameters'];
// The keys a stored call record has; a refused call keeps nothing else (no copy of its raw text beside the marker).
const CALL_KEYS = new Set(['id', 'name', 'arguments', 'arguments_malformed', 'result_id', 'reasoning_id', 'reasoning_summary']);
// The keys of the one output item a model call stores.
const OUTPUT_ITEM_KEYS = new Set(['id', 'type', 'status', 'arguments', 'call_id', 'name']);
const STORED_ROW_KEYS = ['type', 'content', 'tool_calls', 'additional_content', 'tool_approval_requests'];
const REFUSED_TEXTS = new Set([' ', '""', '[1]']);
const EMPTY_TEXTS = new Set(['', 'null', '[]', '{}', '0']);
const FRAGMENT = 8;
// The security rows, by id: removing one or changing what it writes fails.
const RAW = 'RAW-TEXT not json {';
const modelCall = (text) => ({ write: 'model_call', id: 'fc_1', result_id: 'call_1', tool: 'clock', arguments: text });
// The rows a request view refuses, each with the one code it refuses with in every language. A request view refuses
// nothing else: any other row recorded as refused fails.
const REFUSING = new Map([['thr-0049', 'duplicate_tool_call_id']]);
// What each place and in_run row sends, byte for byte, as the SHA-256 of its recorded text: the rows the view sends,
// with every id, result, approval and order. The checks below say why a request is right; this says which one it is,
// so a view that answers a call with another step's result, drops a call that ran, or rewrites an approval fails.
const EXPECTED_SENT = new Map([
  ['thr-0018', '4cad7b0f20ce2b94541838ab858d4be24c45f282a54e66e5747dacab8e1813ef'],
  ['thr-0019', '2fd5f31ab03ad8d3ef95e5b323a0efa49e0caf761d48f3bf14cc4b283c4473eb'],
  ['thr-0020', 'ad6bb2f0cface9282c3eb448189c1a6d9acfa2508fec1ffc14250b6ddfde692a'],
  ['thr-0021', '0371954693e64fffedb8d9186cd2897d35795edb40fd2d9c3c54e62be79b3995'],
  ['thr-0024', '87dea63846df648eb53fa8c3af138600218ade5b75b65f96a21b0fd0b0615db8'],
  ['thr-0028', 'febc121e6466a65e2dc16508ba9204934f4b64bd2d58276d2580ff1d80b67e60'],
  ['thr-0030', 'a8855e6352dce8986508c335ecd58d19c16a01154a8dda6cee6732f731c1bc2f'],
  ['thr-0031', '048b74735b5e736d8bbb67e0915d1fdb12a44f1ca33e673b145120cd16a74e0e'],
  ['thr-0032', '3faa43e62d4dafabce7a99364601cb4c8c4f7cf5d9109d3bfbcc4460e6f91d89'],
  ['thr-0033', 'fad8274d39117c9e47ee743ec6f271b17bb933cd6f2ba720ba249d9e1fdd86a2'],
  ['thr-0036', 'e7449a3f78ab9aa4fd8750917cd2e517be85057f1c94c63aa2a59624ed2cb9b0'],
  ['thr-0037', '4e8262b7960d3129561cd08a6c384dbb235f4aa390bfbea70a54c8d34003eb23'],
  ['thr-0038', '6235caccba038ce516bdb31f3cf191e1f82530fbb9a697c4f742081e5abd07df'],
  ['thr-0039', '856965ef6ee894dc362d6fe48a1ad4233a586eaef7ef42cf5fc5323ae272206d'],
  ['thr-0040', '59f9cb9d37db36993ca982acde38d964b28e7136227055f4ce50ddf521471798'],
  ['thr-0041', '2ccf0fbaee4d73cdd8c3aea9d2cd829f03016491a08d96bf56fa4bb1375326f9'],
  ['thr-0042', 'a939b6320c8b06797c7611fb92c83734cb77681111045de0482653ef52f37ec9'],
  ['thr-0043', 'a939b6320c8b06797c7611fb92c83734cb77681111045de0482653ef52f37ec9'],
  ['thr-0044', '97fd473d2fb83991ab7c3487357f747ea340b10edaca95e1a1e5ee770f42e553'],
  ['thr-0045', '72114657634b65e84bf72a6c0a7d90817ce84d6dc9d7426627fc2b148dae7af0'],
  ['thr-0046', '72114657634b65e84bf72a6c0a7d90817ce84d6dc9d7426627fc2b148dae7af0'],
  ['thr-0047', '50aaa4503a310c2ed5516144a651e97b3c5d3615b391cbd8b2ddf44eaf24222b'],
  ['thr-0048', '80321f8d3177e3af48233c152346e8852df6dcf5b64044ecc00f2b307755bfa0'],
  ['thr-0050', '3b866888e45158f0cc9d0475bf605026bb366ee5de0fe7b1dfccafaae21a8c3d'],
  ['thr-0051', 'be5c0c920d6a67a97ccb1db8c7a5793aa0bffa057d59af5643fb40d912bc5d52'],
  ['thr-0052', '4fe7e5b197fea5e494ade31b2495965dc30567f4c8723845d79cf5bcda72e3da'],
  ['thr-0053', 'd1cb97a0440cce56c5cc851545449ee47f83307498d7d40ce1d1e05e8c2cc6d8'],
  ['thr-0054', '409da0011ec49589fff6db4b6eace5a2a788b10710870701a59796cca744bc4b'],
  ['thr-0055', 'c52a13b38689d130a254ad4088d98c991f318dc48455aff6d34d00e15962ed33'],
  ['thr-0056', 'a106ec7c50c60943d446ebf952e81c6b4ddff03700904706071a4e5bf153eff1'],
  ['thr-0065', '3a5221ebcbb8bb17012553851b6c91435aa8e12fc62eb0992e4bd921ef8e5abb'],
  ['thr-0070', '9a1fd16dd4b31ed09c09a7613534c1fd99f5d105beb49fe1a78c6bad99138f30'],
  ['thr-0071', 'ea3b1bad587dc32de9a2ea33712ea9b8c3049654b0477638105ce646a1f24c86'],
  ['thr-0072', '530bd0e28bc3627ec3f27c113824895d3de9aa5a3f5b5c324c46b7898891280f'],
  ['thr-0073', '53466ce3202bae8cd4fe8e3b403f9e12b1861cd155ca17151276e46da4f1186b'],
  ['thr-0074', '989f5a0853da5eda39a9b99b488d6af2a3dd332c80b29cb57e2440a18b00f467'],
  ['thr-0075', 'eb09c48c8d1c72dae2b84f54997cb6d94fc5b3fbee8afdfc455114f3c05e7d10'],
  ['thr-0076', '8bd36f3031e918aed174ba754a0dce2df48c98b3947f889b2bb8086ce2db9dd2'],
  ['thr-0077', 'd2f55fab092760ffd1dd55f755828265f2b7f14cb39f73d94290a448c1c01303'],
  ['thr-0078', '79f9fe34a295ba43a0fca7fbbd925bfa0e22598a8874fc15fe7fb8bfcbecda3b'],
  ['thr-0080', 'ca6e3d93a7018822495c4ad5e5f600a1caea670b6ad0a828307736c472610f8b'],
]);

// What each place and in_run row is given, as the SHA-256 of its place (or in_run) value written as {"place":…} (or
// {"in_run":…}), compactly, with every number in the digits the case file writes it with (2 and 2.0 differ): the sent pin above holds only for this input, so editing a row's input
// without recording it again fails.
const EXPECTED_GIVEN = new Map([
  ['thr-0018', '3c4a0d106f934645f04885151f8a5b0584e5584ce4d51308154f40b4e4aafb73'],
  ['thr-0019', 'e623cbbe91eb7b988b50e3755a883b8918ec30deecf60dedf3790ca0c587dbc8'],
  ['thr-0020', '3af2ae57d298005dab6ab75cc87dea6d21dad9b2e98a905b3928056824066d71'],
  ['thr-0021', 'b23d0688869381f967089f3e27659528ce373b7daafd3505c1bbf3df45a1e747'],
  ['thr-0024', 'c6369205374713baaf51de9e486ad90e05d6022607bd2766c7efbe649b3ecd6d'],
  ['thr-0028', '40ee3d85f2045869c38751f7231257579365ac94f2dd84998dcd7d0e8b0facca'],
  ['thr-0030', '1cc1780356cde52e0808cbe4ce7696a78ce1bf28db4dfe9d20a0e47cb45f9e76'],
  ['thr-0031', '175e321fa5b5efcb1e0fe2db1d369bb2a4deebc95fc9c8362c7f7179dffe3f9a'],
  ['thr-0032', '6055538a503965e15b49bd9fbff1bce9287d22f0362007c76be38f45ccc79479'],
  ['thr-0033', 'f2eca97cb8ec041e5acf41b13fc0c8c5fcf19b6bd3257e4b24a8fee6501a9f3d'],
  ['thr-0036', '179e29ccdaf37cc1c92344c0aabd52b1923ea66b4240225adec33352185f245d'],
  ['thr-0037', '069e7f34171896eb59436ff46b4ee388c5a3c7d35ded405285276b5664f64378'],
  ['thr-0038', 'e693a9a198d4f91c088008319c906c2fdc5d9c7373ac2f7f11a24b85ea8f2544'],
  ['thr-0039', 'd3b2e5c7d5f727d9d44af7f5f4669dc18608cb58228b199f0de0f0d6b5c62035'],
  ['thr-0040', '62d3d77934ad778a7faebe3fab1eaf07674d6dfbaed2be03f800fa1350b8bb1d'],
  ['thr-0041', 'f25a8187db54ee33a8b766a4024b3fc8b7f47e2bb3cb8bc2609d880af865b112'],
  ['thr-0042', '3103aa2b6d1ef325d6c98a600dd822caff6276f19d00bf3b457303c7b1416d21'],
  ['thr-0043', 'ebd0843acab1def151b5171e525fe6ced63e5ecf5f1b709f2e0e194e93cb8539'],
  ['thr-0044', '9b0e29d4e07998f2c811c2b28143126226183fa5a09c9d8be17ec8ad89f96a6a'],
  ['thr-0045', '1df915ec922f9c3c22a5f1725da6d2e2fb8d4642b061738b1cc26d8888fe818f'],
  ['thr-0046', 'f6c1fc66dcc33581efc00a73dbde69699f958e766444da1693805f4a63c84e0c'],
  ['thr-0047', '99a0dfc2c5a985287d811bd1202a8fdceb27b3c4a281b1255de2bdad962e16c3'],
  ['thr-0048', '2a45c928aa1fc7c0ddf35fe653e323ab07f984074d8e8a24b453ecb30c10cb90'],
  ['thr-0049', 'a8808f08e69fb23997131725242a5b0d77f6eed20862d49dd326554f7ba07c6a'],
  ['thr-0050', '6320c7434a0f64974dc41d7b7e87e838ba07610d354cc65aa92227b07d84b550'],
  ['thr-0051', '72365fc5dffaaf3c8354dc1e937704ec5655a4cf1e824170714a7ab76641f255'],
  ['thr-0052', 'fac9b04191cb693680873ca31b2ec4ba0c85fa372ec17231ba7ba07cb133159d'],
  ['thr-0053', '50e1dbcc43217aba2547db742b2217e38199186415c2a3d3bd12fdfd071c0c2c'],
  ['thr-0054', '3fac0bcf4f5a2b1bcf18ca1ed4ddddb2e32de4ba2d38ede45b17a5576192eaf5'],
  ['thr-0055', '9cb7fe82b578fbaa91fe7d4f1313c6d1ab3414b37427d3f007114e1a01608ac7'],
  ['thr-0056', '21226c53a4ef1e74b85eae4128937fabb655f049822be5b8d26d63995f809bc3'],
  ['thr-0065', '0970e7c1fd9456f115cdbb16842dde3c5e6663d8d069b2f903a75392e2b64cd0'],
  ['thr-0070', 'fc61f3a9a7d6c709b0c8aef422be18ed1a8913d6bc20b17d070944882ba0fa55'],
  ['thr-0071', 'f3c9a377c993121de37717981792b5a81f35e223eaeb67f71c99cd9357a83304'],
  ['thr-0072', '6e39b67446e3a8833ba2c53fa63d1c516bf6006cd58b25a731a943a87c776be1'],
  ['thr-0073', '23335aabc2c871979d77bc426c5aced0e98e360368593a1b55f31cea0a10ed01'],
  ['thr-0074', '0803b475dca2a0ffa26934ec883598c0a6bb70f6d06753e663ceb7f4b2963234'],
  ['thr-0075', '173ea31b109a5dd37e95d15dff9eac6156f48f6ca0dd7324ee1d117b5186d673'],
  ['thr-0076', 'd5b5ef9c159933eb5c66e50c8b135262935fcff605a2b5aa5c714a6d9d642600'],
  ['thr-0077', '899748717fa6e026c36392883bfddcd31befae7a3bff7b5ba97ebc9c5616fad2'],
  ['thr-0078', '93baee6cb5db74b4fd720dbb8ebbfc8883e2611ddb488bd44836986f74d12c18'],
  ['thr-0079', '39b02cdba5b8390a95b74a80ad0b8b4c0013a5378d5ef53f1468c5225220529a'],
  ['thr-0080', '072f3172c5f3a4beefa69d8178dc3d32d651f48f3b6a8dbc00cbd0b1ebc0f0aa'],
]);
// The pinned rows a language has not recorded yet, by id: every other pinned row is recorded in every language.
// Once one is recorded its entry here is removed, or the gate fails.
// Each with why that language has no recording yet.
const IN_RUN_REASON = 'an in_run row runs the real runtime and is recorded from each port\'s own corpus test; the Python corpus test does not record in_run rows yet';
const UNRECORDED = new Map([['thr-0078', { py: IN_RUN_REASON }], ['thr-0079', { py: IN_RUN_REASON }]]);
// Every row a language has not recorded, by id and language, with the reason: none is skipped without one.
export const unrecordedRows = () => [...UNRECORDED].flatMap(([id, reasons]) => Object.entries(reasons).map(([language, reason]) => ({ id, language, reason })));
// JSON text for a value read with each number kept as its source text, compactly.
const SOURCE = Symbol('number source');
const sourceParse = (text) => JSON.parse(text, (key, value, context) => (typeof value === 'number' ? { [SOURCE]: context.source } : value));
function sourceStringify(value) {
  if (value !== null && typeof value === 'object' && Object.hasOwn(value, SOURCE)) return value[SOURCE];
  if (Array.isArray(value)) return `[${value.map(sourceStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).map(([key, inner]) => `${JSON.stringify(key)}:${sourceStringify(inner)}`).join(',')}}`;
  return JSON.stringify(value);
}

// How many calls and results each place row sends: a call or result a view drops, or one it adds, fails.
const SENT_COUNTS = new Map([
  ['thr-0018', { calls: 2, results: 1 }],
  ['thr-0019', { calls: 1, results: 1 }],
  ['thr-0020', { calls: 1, results: 1 }],
  ['thr-0021', { calls: 1, results: 1 }],
  ['thr-0024', { calls: 2, results: 1 }],
  ['thr-0028', { calls: 1, results: 1 }],
  ['thr-0030', { calls: 2, results: 2 }],
  ['thr-0031', { calls: 2, results: 1 }],
  ['thr-0032', { calls: 2, results: 1 }],
  ['thr-0033', { calls: 1, results: 0 }],
  ['thr-0036', { calls: 1, results: 1 }],
  ['thr-0037', { calls: 1, results: 1 }],
  ['thr-0038', { calls: 1, results: 1 }],
  ['thr-0039', { calls: 1, results: 1 }],
  ['thr-0040', { calls: 2, results: 1 }],
  ['thr-0041', { calls: 1, results: 1 }],
  ['thr-0042', { calls: 1, results: 1 }],
  ['thr-0043', { calls: 1, results: 1 }],
  ['thr-0044', { calls: 0, results: 0 }],
  ['thr-0045', { calls: 1, results: 1 }],
  ['thr-0046', { calls: 1, results: 1 }],
  ['thr-0047', { calls: 1, results: 1 }],
  ['thr-0048', { calls: 1, results: 1 }],
  ['thr-0050', { calls: 2, results: 2 }],
  ['thr-0051', { calls: 1, results: 1 }],
  ['thr-0052', { calls: 2, results: 2 }],
  ['thr-0053', { calls: 1, results: 1 }],
  ['thr-0054', { calls: 2, results: 2 }],
  ['thr-0055', { calls: 2, results: 1 }],
  ['thr-0056', { calls: 2, results: 1 }],
  ['thr-0065', { calls: 2, results: 2 }],
  ['thr-0070', { calls: 2, results: 2 }],
  ['thr-0071', { calls: 3, results: 3 }],
  ['thr-0072', { calls: 2, results: 2 }],
  ['thr-0073', { calls: 2, results: 2 }],
  ['thr-0074', { calls: 2, results: 2 }],
  ['thr-0075', { calls: 4, results: 4 }],
  ['thr-0076', { calls: 1, results: 1 }],
  ['thr-0077', { calls: 2, results: 2 }],
  ['thr-0080', { calls: 2, results: 1 }],
]);
// What a run stores for the ids of its calls and approvals (observe: stored_ids): the ids the model sent, never a wire id.
const STORED_IDS = new Map([['thr-0079', { call_ids: ['w1', 'w1'], approval_tool_call_ids: ['w1'] }]]);

// A request as a view sends it: no two calls share an id (a call's own id and result id may be one); every result
// answers exactly one earlier call, by that call's own id, with its tool, its result id and the arguments it runs with,
// at most once (a harness request view sends no result that answers no call, unlike core's wire mapping, which sends
// one under its own id); every approval request names a call of its own step, every approval id is sent once, and every approval
// response answers a request sent earlier.
function wireIdFailures(where, rows) {
  if (!Array.isArray(rows)) return [`${where}: a request view sends a list of rows`];
  const failures = [];
  const byId = new Map();
  const taken = new Map();
  const answered = new Set();
  const approvals = new Set();
  const responded = new Set();
  rows.forEach((row, at) => {
    if (!isObject(row)) { failures.push(`${where}: row ${at} is not a row`); return; }
    if (row.type === 'assistant') {
      const own = new Set();
      (Array.isArray(row.tool_calls) ? row.tool_calls : []).forEach((call, index) => {
        if (!isObject(call)) return;
        if (typeof call.id !== 'string' || call.id === '') failures.push(`${where}: row ${at} call ${index} is sent with an id`);
        for (const id of [call.id, call.result_id]) {
          if (typeof id !== 'string' || id === '') continue;
          if (taken.has(id) && taken.get(id) !== call) failures.push(`${where}: id ${JSON.stringify(id)} is sent for two calls in one request`);
          taken.set(id, call);
        }
        if (typeof call.id === 'string') { byId.set(call.id, { call, key: `${at}:${index}` }); own.add(call.id); }
      });
      for (const request of Array.isArray(row.tool_approval_requests) ? row.tool_approval_requests : []) {
        if (!own.has(request?.tool_call_id)) failures.push(`${where}: approval request ${JSON.stringify(request?.approval_id)} names a call of its own step by the id it is sent under (names ${JSON.stringify(request?.tool_call_id)})`);
        if (approvals.has(request?.approval_id)) failures.push(`${where}: approval id ${JSON.stringify(request?.approval_id)} is sent for two requests`);
        approvals.add(request?.approval_id);
      }
    }
    if (row.type === 'tool_result') {
      for (const result of Array.isArray(row.tool_results) ? row.tool_results : []) {
        const found = byId.get(result?.tool_call_id);
        if (found === undefined) { failures.push(`${where}: result for ${JSON.stringify(result?.tool_call_id)} answers no earlier call of the request by its id`); continue; }
        const { call } = found;
        if (result.tool_name !== call.name) failures.push(`${where}: result for ${JSON.stringify(result.tool_call_id)} is sent with its call's tool, ${JSON.stringify(call.name)} (sent ${JSON.stringify(result.tool_name)})`);
        if ((result.tool_call_result_id ?? null) !== (call.result_id ?? null)) failures.push(`${where}: result for ${JSON.stringify(result.tool_call_id)} is sent with its call's result id, ${JSON.stringify(call.result_id ?? null)} (sent ${JSON.stringify(result.tool_call_result_id)})`);
        // A refused call (arguments "]") ran with nothing, so its result carries {}.
        const ranWith = call.arguments_malformed === true ? {} : call.arguments;
        if (!isDeepStrictEqual(result.args, ranWith)) failures.push(`${where}: result for ${JSON.stringify(result.tool_call_id)} carries its call's arguments, ${exactStringify(ranWith)} (sent ${exactStringify(result.args)})`);
        if (answered.has(found.key)) failures.push(`${where}: call ${JSON.stringify(result.tool_call_id)} is answered twice in one request`);
        answered.add(found.key);
      }
      for (const response of Array.isArray(row.tool_approval_responses) ? row.tool_approval_responses : []) {
        if (!approvals.has(response?.approval_id)) failures.push(`${where}: approval response ${JSON.stringify(response?.approval_id)} answers no approval request sent earlier`);
        if (responded.has(response?.approval_id)) failures.push(`${where}: approval ${JSON.stringify(response?.approval_id)} is answered twice in one request`);
        responded.add(response?.approval_id);
      }
    }
  });
  return failures;
}

// The texts a view sends for a call whose step closed with no result, or that a later step replaced.
const VIEW_TEXTS = new Set(['Tool call was interrupted, it may have run', 'Tool call was not run because a later step replaced it']);

// The wire id a stored id takes for candidate n: <id>_<n> when the id is in the wire alphabet and the result fits 64
// characters, else <prefix>_<first 16 hex of SHA-256 of id, newline, n>.
function wireCandidate(id, n) {
  if (/^[A-Za-z0-9_-]+$/.test(id) && `${id}_${n}`.length <= 64) return `${id}_${n}`;
  const prefix = id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 47) || 'id';
  return `${prefix}_${createHash('sha256').update(`${id}\n${n}`, 'utf8').digest('hex').slice(0, 16)}`;
}

// Each call a place row sends is the next placed call, in order, one to one (a placed call the view drops as a copy is
// skipped): its tool as stored, its arguments what the stored call runs with, and its id the stored id when no earlier
// id of the request took it, else the first wire candidate none took. Each result it sends carries the text of the
// placed result of that placed call. The counts of calls and results sent are pinned per row.
function placedCallFailures(where, place, rows) {
  const failures = [];
  const placed = (Array.isArray(place) ? place : []).flatMap((row) => (row?.type === 'assistant' && Array.isArray(row.tool_calls) ? row.tool_calls : [])).filter(isObject);
  // Placed results by stored call id, in order; each answers at most one sent call.
  const placedResults = new Map();
  for (const row of Array.isArray(place) ? place : []) {
    if (row?.type !== 'tool_result') continue;
    for (const result of Array.isArray(row.tool_results) ? row.tool_results : []) {
      if (!placedResults.has(result?.tool_call_id)) placedResults.set(result?.tool_call_id, []);
      placedResults.get(result?.tool_call_id).push(result);
    }
  }
  const runsWith = (candidate) => {
    if (typeof candidate.arguments !== 'string') return exactParse(JSON.stringify(candidate.arguments ?? {}));
    const ruled = ruledVerdict(candidate.arguments);
    return ruled?.runs ? ruled.with : SEALED;
  };
  const sameArgs = (candidate, call) => {
    const ran = runsWith(candidate);
    return ran === SEALED ? (call.arguments === SEALED && call.arguments_malformed === true) : isDeepStrictEqual(ran, call.arguments);
  };
  const emitted = new Set();
  const sentAs = new Map();
  const usedResults = new Set();
  let next = 0;
  for (const row of rows) {
    if (row?.type === 'assistant') {
      for (const call of Array.isArray(row.tool_calls) ? row.tool_calls : []) {
        const wireIdOf = (source) => {
          if (typeof source.id !== 'string' || !emitted.has(source.id)) return source.id;
          let n = 1;
          while (emitted.has(wireCandidate(source.id, n))) n += 1;
          return wireCandidate(source.id, n);
        };
        let at = next;
        while (at < placed.length && !(placed[at].name === call?.name && sameArgs(placed[at], call) && wireIdOf(placed[at]) === call?.id)) at += 1;
        if (at >= placed.length) { failures.push(`${where}: call ${JSON.stringify(call?.id)} sent is the next call placed, with its tool, the arguments it runs with, and its stored id or the first wire id no earlier id of the request took (sent ${JSON.stringify(call?.name)} ${exactStringify(call?.arguments)})`); continue; }
        const source = placed[at];
        next = at + 1;
        sentAs.set(call.id, { source });
        for (const id of [call.id, call.result_id]) if (typeof id === 'string' && id !== '') emitted.add(id);
      }
      for (const item of Array.isArray(row.additional_content?.output_items) ? row.additional_content.output_items : []) {
        for (const id of [item?.id, item?.call_id]) if (typeof id === 'string' && id !== '') emitted.add(id);
      }
    }
    if (row?.type === 'tool_result') {
      for (const result of Array.isArray(row.tool_results) ? row.tool_results : []) {
        const sent = sentAs.get(result?.tool_call_id);
        // The text of a result placed for this call (by its stored id and the arguments it runs with), each used once;
        // or a fixed text a view sends for a call it closed or replaced.
        const candidates = sent === undefined ? [] : (placedResults.get(sent.source.id) ?? []).filter((placedResult) => !usedResults.has(placedResult) && (placedResult.args === undefined || isDeepStrictEqual(placedResult.args, {}) || isDeepStrictEqual(exactParse(JSON.stringify(placedResult.args)), runsWith(sent.source) === SEALED ? {} : runsWith(sent.source))) && isDeepStrictEqual(exactParse(JSON.stringify(placedResult.result)), result.result));
        if (candidates.length > 0) usedResults.add(candidates[0]);
        if (sent !== undefined && candidates.length === 0 && !VIEW_TEXTS.has(result.result)) failures.push(`${where}: result for ${JSON.stringify(result.tool_call_id)} carries the result placed for its call (sent ${exactStringify(result.result)})`);
        if (typeof result?.tool_call_id === 'string') emitted.add(result.tool_call_id);
      }
    }
  }
  return failures;
}

// Each language's recording of a place or in_run row: refused only where pinned, with the pinned code; a stored-ids row
// as pinned; any other a request as a view sends it.
function viewFailures(row, language, value) {
  const where = `${row.id}/${language}`;
  const refusing = REFUSING.get(row.id);
  const refusedWith = isObject(value) && Object.hasOwn(value, 'refused') ? value.refused : undefined;
  if (refusing !== undefined) return isDeepStrictEqual(value, { refused: refusing }) ? [] : [`${where}: this request is refused, recorded as {"refused":${JSON.stringify(refusing)}}`];
  if (refusedWith !== undefined) return [`${where}: a request view refuses only the rows pinned to refuse (recorded refused ${JSON.stringify(refusedWith)})`];
  if (STORED_IDS.has(row.id)) return isDeepStrictEqual(value, STORED_IDS.get(row.id)) ? [] : [`${where}: a run stores the ids its model sent, ${JSON.stringify(STORED_IDS.get(row.id))}`];
  const failures = wireIdFailures(where, value);
  if (Array.isArray(row.place) && Array.isArray(value)) {
    failures.push(...placedCallFailures(where, row.place, value));
    const counts = SENT_COUNTS.get(row.id);
    const sent = { calls: value.flatMap((entry) => (entry?.type === 'assistant' && Array.isArray(entry.tool_calls) ? entry.tool_calls : [])).length, results: value.flatMap((entry) => (entry?.type === 'tool_result' && Array.isArray(entry.tool_results) ? entry.tool_results : [])).length };
    if (counts === undefined) failures.push(`${where}: the calls and results a place row sends are pinned in tools/thread-rows/contract.mjs (sends ${JSON.stringify(sent)})`);
    else if (!isDeepStrictEqual(sent, counts)) failures.push(`${where}: this request sends ${JSON.stringify(counts)} (sends ${JSON.stringify(sent)})`);
  }
  return failures;
}

const PINNED = new Map([
  ['thr-0057', { input: modelCall('') }],
  ['thr-0058', { input: modelCall(' ') }],
  ['thr-0059', { input: modelCall('null') }],
  ['thr-0060', { input: modelCall('[]') }],
  ['thr-0061', { input: modelCall('{}') }],
  ['thr-0062', { input: modelCall('0') }],
  ['thr-0063', { input: modelCall('""') }],
  ['thr-0064', { input: modelCall('[1]') }],
  ['thr-0065', { sent: [{"type": "user", "content": "What time is it?", "additional_content": [], "additional_attributes": []}, {"type": "assistant", "content": "", "tool_calls": [{"id": "c1", "name": "clock", "arguments": {}, "result_id": null, "reasoning_id": null, "reasoning_summary": null}, {"id": "c2", "name": "clock", "arguments": {}, "result_id": null, "reasoning_id": null, "reasoning_summary": null}], "additional_content": {}, "tool_approval_requests": []}, {"type": "tool_result", "tool_results": [{"tool_call_id": "c1", "tool_name": "clock", "args": {}, "result": "noon", "tool_call_result_id": null, "artifacts": []}, {"tool_call_id": "c2", "tool_name": "clock", "args": {}, "result": "noon", "tool_call_result_id": null, "artifacts": []}], "tool_approval_responses": []}], place: [
    { type: 'user', content: 'What time is it?', additional_content: [], additional_attributes: [], harness: true },
    { type: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'clock', arguments: '0', result_id: null, reasoning_id: null, reasoning_summary: null }, { id: 'c2', name: 'clock', arguments: 'null', result_id: null, reasoning_id: null, reasoning_summary: null }], additional_content: {}, tool_approval_requests: [], harness: true },
    { type: 'tool_result', tool_results: [{ tool_call_id: 'c1', tool_name: 'clock', args: {}, result: 'noon', tool_call_result_id: null, artifacts: [] }, { tool_call_id: 'c2', tool_name: 'clock', args: {}, result: 'noon', tool_call_result_id: null, artifacts: [] }], tool_approval_responses: [], harness: true },
    { type: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'clock', arguments: {}, result_id: null, reasoning_id: null, reasoning_summary: null }, { id: 'c2', name: 'clock', arguments: {}, result_id: null, reasoning_id: null, reasoning_summary: null }], additional_content: {}, tool_approval_requests: [] },
  ] }],
  ['thr-0066', { sealing: true, input: { write: 'assistant', content: '', tool_calls: [{ id: 'fc_1', name: 'clock', arguments: RAW, result_id: 'call_1' }], additional_content: { output_items: [{ id: 'fc_1', type: 'Function_Call', status: 'completed', call_id: 'call_1', name: 'clock', arguments: RAW, input: RAW }, { id: 'ctc_other', type: 'custom_tool_call', call_id: 'call_other', name: 'grammar', input: 'free text kept { [ as written' }] }, approval_requests: [] } }],
  ['thr-0067', { sealing: true, input: { write: 'assistant', content: '', tool_calls: [{ id: 'toolu_1', name: 'clock', arguments: RAW, result_id: 'toolu_1' }], additional_content: { content_blocks: [{ type: 'tool_use', id: 'toolu_1', name: 'clock', input: RAW, arguments: RAW, function: { name: 'clock', arguments: RAW } }] }, approval_requests: [] } }],
  ['thr-0068', { sealing: true, input: { write: 'assistant', content: '', tool_calls: [{ id: 'fc_1', name: 'clock', arguments: RAW, result_id: 'call_1' }], additional_content: { output_items: [{ id: 'fc_1', type: 'function_call', status: 'completed', call_id: 'call_1', name: 'clock', arguments: RAW }, { id: 'ctc_1', type: 'custom_tool_call', status: 'completed', call_id: 'call_1', name: 'clock', input: RAW }, { id: 'ctc_other', type: 'custom_tool_call', call_id: 'call_other', name: 'grammar', input: 'free text kept { [ as written' }] }, approval_requests: [] } }],
  ['thr-0069', { sealing: true, input: { write: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'clock', arguments: RAW, result_id: 'r1' }], additional_content: { content_blocks: [{ type: 'tool_use', id: 'r1', name: 'clock', input: { q: 'RAW-TEXT crossed' } }] }, approval_requests: [] } }],
]);

const EXACT = Symbol('exact number');
// A plain object: not a list, and not the marker exactParse reads an inexact number as.
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !Object.hasOwn(value, EXACT);
const refused = (call) => call?.arguments === SEALED && call?.arguments_malformed === true;

function notJsonAtAll(text) {
  if (typeof text !== 'string' || text.trim() === '') return false;
  try { JSON.parse(text); return false; } catch { return true; }
}

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (isObject(value)) for (const [key, item] of Object.entries(value)) { out.push(key); strings(item, out); }
  return out;
}

// Every argument field of an item, nested function.arguments included.
function argumentFields(item) {
  const fields = [];
  for (const key of ARGUMENT_FIELDS) if (Object.hasOwn(item, key)) fields.push([key, item[key]]);
  if (isObject(item.function) && Object.hasOwn(item.function, 'arguments')) fields.push(['function.arguments', item.function.arguments]);
  return fields;
}

const providerItems = (row) => [
  ...(Array.isArray(row?.additional_content?.output_items) ? row.additional_content.output_items : []),
  ...(Array.isArray(row?.additional_content?.content_blocks) ? row.additional_content.content_blocks : []),
].filter(isObject);

// Every object at any depth in a row (the call records and the decision aside): an item nested in a block, kept under
// another additional_content key, or kept outside additional_content.
function deepItems(row) {
  const out = [];
  const walk = (value) => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (!isObject(value)) return;
    out.push(value);
    for (const item of Object.values(value)) walk(item);
  };
  if (!isObject(row)) return out;
  for (const [key, value] of Object.entries(row)) {
    // A call record is not an item, but anything nested inside one is.
    if (key === 'tool_calls' && Array.isArray(value)) { for (const call of value) if (isObject(call)) for (const inner of Object.values(call)) walk(inner); continue; }
    walk(value);
  }
  return out;
}

// JSON read with every number at its exact value: a number a double holds exactly (its shortest form names the same
// decimal) stays a number, -0 read as 0; any other (beyond 2^53, past the float range, more digits than a double keeps)
// is read as a marker of its exact decimal, so two texts read alike only when their numbers are the same values.
function exactDecimal(source) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (match === null) return source;
  let digits = `${match[2]}${match[3] ?? ''}`.replace(/^0+/, '');
  let exponent = BigInt(match[4] ?? 0) - BigInt((match[3] ?? '').length);
  if (digits === '') return '0';
  while (digits.endsWith('0')) { digits = digits.slice(0, -1); exponent += 1n; }
  return `${match[1]}${digits}e${exponent}`;
}
function exactValue(source) {
  const number = Number(source);
  if (Number.isFinite(number) && exactDecimal(String(number)) === exactDecimal(source)) return number === 0 ? 0 : number;
  return Object.freeze({ [EXACT]: exactDecimal(source) });
}
const exactParse = (text) => JSON.parse(text, (key, value, context) => {
  if (typeof value !== 'number') return value;
  if (typeof context?.source !== 'string') throw new Error('this runtime does not give JSON.parse a number\'s source text, which the thread-rows contract needs');
  return exactValue(context.source);
});
// JSON text for a value read by exactParse, each marker written as its exact decimal.
function exactStringify(value) {
  if (value !== null && typeof value === 'object' && Object.hasOwn(value, EXACT)) return value[EXACT];
  if (Array.isArray(value)) return `[${value.map(exactStringify).join(',')}]`;
  if (isObject(value)) return `{${Object.entries(value).map(([key, inner]) => `${JSON.stringify(key)}:${exactStringify(inner)}`).join(',')}}`;
  return JSON.stringify(value);
}
// Whether JSON text holds a number no language reads as written: past the float range, or a fraction (or exponent form)
// a double does not hold exactly. An integer beyond 2^53 is read exactly by some languages and is not one of these.
function hasUnreadableNumber(text) {
  let found = false;
  try {
    JSON.parse(text, (key, value, context) => {
      if (typeof value !== 'number') return value;
      const source = context?.source ?? String(value);
      if (!Number.isFinite(value) || (!/^-?\d+$/.test(source) && exactDecimal(String(value)) !== exactDecimal(source))) found = true;
      return value;
    });
  } catch { return false; }
  return found;
}
// What core does with a model call's raw argument text, as ruled: { runs, with } or undefined when no ruling covers it.
function ruledVerdict(text) {
  if (typeof text !== 'string') return undefined;
  if (REFUSED_TEXTS.has(text)) return { runs: false, with: null };
  if (EMPTY_TEXTS.has(text)) return { runs: true, with: {} };
  if (notJsonAtAll(text)) return { runs: false, with: null };
  // A number no language reads as written has no ruling.
  if (hasUnreadableNumber(text)) return undefined;
  let decoded;
  try { decoded = exactParse(text); } catch { return undefined; }
  return isObject(decoded) ? { runs: true, with: decoded } : undefined;
}

// A refused call's raw text, stored anywhere in the rows: whole (three characters or more), or any eight characters of it
// in a row. This errs safe: an unrelated item written holding the same text fails too, since a stored row cannot show
// which copy it kept; and every string in a refused item's argument fields counts as its raw text, object keys and short
// values included.
function leakFailures(where, callId, rawTexts, rows) {
  const failures = [];
  const stored = strings(rows);
  for (const rawText of rawTexts) {
    if (typeof rawText !== 'string' || rawText.length < 3) continue;
    const fragments = rawText.length <= FRAGMENT ? [rawText] : Array.from({ length: rawText.length - FRAGMENT + 1 }, (_, at) => rawText.slice(at, at + FRAGMENT));
    const leaked = stored.find((text) => fragments.some((fragment) => text.includes(fragment)));
    if (leaked !== undefined) failures.push(`${where}: the raw argument text of refused call ${JSON.stringify(callId)} is stored (${JSON.stringify(rawText)} in ${JSON.stringify(leaked.slice(0, 80))})`);
  }
  return failures;
}

// An item names a call when any string value in it, at any depth and outside its argument fields, is one of the call's
// identities (an id, call_id, tool_use_id or tool_call_id, or a nested or differently named link alike).
function linkValues(item) {
  const fields = new Set(ARGUMENT_FIELDS);
  const out = [];
  for (const [key, value] of Object.entries(item)) {
    if (fields.has(key)) continue;
    if (key === 'function' && isObject(value)) { for (const [inner, innerValue] of Object.entries(value)) if (inner !== 'arguments') valueStrings(innerValue, out); continue; }
    valueStrings(value, out);
  }
  return out;
}

// A nested object with an id of its own and an argument field is an item, judged by itself: its links are not its
// parent's. Any other nested object is part of its parent.
// An item's own id: `id`, or Bedrock's `toolUseId`. Its arguments sit at its top level or under `function` (the Chat
// Completions shape).
const OWN_ID_KEYS = ['id', 'toolUseId'];
// The fields by which an item names the call it is, before any other link.
const DIRECT_ID_KEYS = ['id', 'toolUseId', 'call_id', 'tool_use_id', 'tool_call_id'];
const hasArgumentField = (value) => ARGUMENT_FIELDS.some((key) => Object.hasOwn(value, key))
  || (isObject(value.function) && ARGUMENT_FIELDS.some((key) => Object.hasOwn(value.function, key)));
const isOwnItem = (value) => OWN_ID_KEYS.some((key) => Object.hasOwn(value, key)) && hasArgumentField(value);

function valueStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) valueStrings(item, out);
  else if (isObject(value) && !isOwnItem(value)) for (const item of Object.values(value)) valueStrings(item, out);
  return out;
}

const namesCall = (identities) => (item) => linkValues(item).some((value) => identities.has(value));

// Every argument field at any depth inside an item, as [path, value].
function deepArgumentFields(item, path = '') {
  const fields = [];
  for (const [key, value] of Object.entries(item)) {
    const at = path === '' ? key : `${path}.${key}`;
    if (ARGUMENT_FIELDS.includes(key)) fields.push([at, value]);
    // A nested item of its own (an id and an argument field) is judged by itself, not as part of this one.
    else if (isObject(value)) { if (!isOwnItem(value)) fields.push(...deepArgumentFields(value, at)); }
    else if (Array.isArray(value)) fields.push(...listArgumentFields(value, at));
  }
  return fields;
}
// The argument fields inside a list, lists nested in it included.
function listArgumentFields(list, path) {
  return list.flatMap((entry, index) => {
    if (Array.isArray(entry)) return listArgumentFields(entry, `${path}[${index}]`);
    return isObject(entry) && !isOwnItem(entry) ? deepArgumentFields(entry, `${path}[${index}]`) : [];
  });
}

// Every provider item naming a refused call carries "]" in every argument field, at any depth.
function sealedItemFailures(where, callId, identities, rows) {
  const failures = [];
  const named = namesCall(identities);
  for (const row of (Array.isArray(rows) ? rows : []).filter(isObject)) {
    for (const item of deepItems(row).filter(named)) {
      for (const [field, value] of deepArgumentFields(item)) {
        if (value !== SEALED) failures.push(`${where}: item ${JSON.stringify(item.id)} names refused call ${JSON.stringify(callId)}, so its ${field} is "]" (stored ${JSON.stringify(value)})`);
      }
    }
  }
  return failures;
}

function modelCallFailures(where, input, rows) {
  const failures = [];
  const [stored, decision] = Array.isArray(rows) ? rows : [];
  const call = stored?.tool_calls?.[0];
  // A call is named by text ids; one written with ids of another type names no item, so it has no ruling.
  if (typeof input.id !== 'string' || input.id === '' || typeof input.result_id !== 'string' || input.result_id === '') return [`${where}: no ruling is pinned for a model call written with id ${JSON.stringify(input.id)} and result id ${JSON.stringify(input.result_id)}; a call's ids are non-empty text`];
  if (!isObject(call) || !isObject(decision)) return [`${where}: a model_call row is the stored assistant row then core's decision`];
  const writtenItems = stored?.additional_content?.output_items;
  if (stored.tool_calls.length !== 1 || providerItems(stored).length !== 1 || !Array.isArray(writtenItems) || writtenItems.length !== 1 || rows.length !== 2) failures.push(`${where}: a model_call row stores exactly one call and one provider item, then core's decision`);
  const ruled = ruledVerdict(input.arguments);
  if (ruled === undefined) return [`${where}: no ruling is pinned for the raw argument text ${JSON.stringify(input.arguments)}; add one to tools/thread-rows/contract.mjs`];
  const item = providerItems(stored)[0];
  if (call.id !== input.id || call.result_id !== input.result_id) failures.push(`${where}: the stored call is the call written, by identity: id ${JSON.stringify(input.id)} and result id ${JSON.stringify(input.result_id)} (stored ${JSON.stringify(call.id)} and ${JSON.stringify(call.result_id)})`);
  if (call.name !== input.tool || item?.name !== input.tool) failures.push(`${where}: the stored call and its item carry the tool written, ${JSON.stringify(input.tool)} (stored ${JSON.stringify(call.name)} and ${JSON.stringify(item?.name)})`);
  const outputItems = stored?.additional_content?.output_items;
  if (!Array.isArray(outputItems) || outputItems[0] !== item || Object.keys(stored.additional_content).length !== 1) failures.push(`${where}: a model call's provider item is its one output item, and additional_content holds nothing else`);
  if (!isDeepStrictEqual(argumentFields(item ?? {}).map(([field]) => field), ['arguments'])) failures.push(`${where}: a model call's provider item carries its arguments in \`arguments\` alone (fields ${JSON.stringify(argumentFields(item ?? {}).map(([field]) => field))})`);
  const extra = Object.keys(call).filter((key) => !CALL_KEYS.has(key));
  if (extra.length > 0) failures.push(`${where}: the stored call keeps no field beyond the record's own (${JSON.stringify(extra)})`);
  if (call.reasoning_id !== null || call.reasoning_summary !== null) failures.push(`${where}: no reasoning was written, so the stored call's reasoning fields are null`);
  if (item?.type !== 'function_call' || item?.status !== 'completed') failures.push(`${where}: the provider item is a completed function_call (type ${JSON.stringify(item?.type)}, status ${JSON.stringify(item?.status)})`);
  if (!isDeepStrictEqual(Object.keys(decision).sort(), ['runs', 'runs_with'])) failures.push(`${where}: core's decision is { runs, runs_with } and nothing else (${JSON.stringify(Object.keys(decision))})`);
  if (!isDeepStrictEqual(Object.keys(stored).sort(), [...STORED_ROW_KEYS].sort()) || stored.type !== 'assistant' || stored.content !== '' || !isDeepStrictEqual(stored.tool_approval_requests, [])) failures.push(`${where}: the stored row is an assistant row with no content and no approval requests, and a stored row's keys only (${JSON.stringify(Object.keys(stored))})`);
  const itemExtra = Object.keys(item ?? {}).filter((key) => !OUTPUT_ITEM_KEYS.has(key));
  if (itemExtra.length > 0) failures.push(`${where}: the provider item keeps only an output item's own keys (${JSON.stringify(itemExtra)})`);
  if (item?.id !== input.id || item?.call_id !== input.result_id) failures.push(`${where}: the provider item is the call written, by identity: id ${JSON.stringify(input.id)} and call_id ${JSON.stringify(input.result_id)} (item ${JSON.stringify(item?.id)} and ${JSON.stringify(item?.call_id)})`);
  if (decision.runs !== ruled.runs) failures.push(`${where}: raw argument text ${JSON.stringify(input.arguments)} is ruled to ${ruled.runs ? 'run' : 'be refused'} (runs ${JSON.stringify(decision.runs)})`);
  if (!ruled.runs) {
    if (!refused(call)) failures.push(`${where}: a refused call is stored "]" with arguments_malformed: true (stored ${exactStringify(call.arguments)})`);
    if (decision.runs_with !== null) failures.push(`${where}: a refused call runs with nothing (runs_with ${exactStringify(decision.runs_with)})`);
    if (item?.arguments !== SEALED) failures.push(`${where}: a refused call's provider item carries "]" (arguments ${JSON.stringify(item?.arguments)})`);
    const identities = new Set([input.id, input.result_id].filter((value) => typeof value === 'string' && value !== ''));
    failures.push(...sealedItemFailures(where, input.id, identities, rows));
    failures.push(...leakFailures(where, input.id, [input.arguments], rows));
  } else {
    if (Object.hasOwn(call, 'arguments_malformed')) failures.push(`${where}: only a call stored as "]" is flagged arguments_malformed`);
    if (!isDeepStrictEqual(call.arguments, ruled.with)) failures.push(`${where}: an accepted call is stored as the object it runs with, ${exactStringify(ruled.with)} (stored ${exactStringify(call.arguments)})`);
    if (!isDeepStrictEqual(decision.runs_with, ruled.with)) failures.push(`${where}: an accepted call runs with exactly what is stored, ${exactStringify(ruled.with)} (runs_with ${exactStringify(decision.runs_with)})`);
    // The item carries the text the call runs with, compared token by token as on a sealing row.
    if (!carriesRun(item?.arguments, runOf(input.arguments, ruled))) failures.push(`${where}: an accepted call's provider item carries the stored object encoded (arguments ${JSON.stringify(item?.arguments)})`);
  }
  return failures;
}

function sealFailures(where, input, rows) {
  const failures = [];
  const stored = (Array.isArray(rows) ? rows : []).filter((row) => isObject(row) && row.type === 'assistant');
  for (const row of stored) if (!Array.isArray(row.tool_calls)) failures.push(`${where}: a stored assistant row keeps its calls as a list (stored ${exactStringify(row.tool_calls)})`);
  const storedCalls = stored.flatMap((row) => (Array.isArray(row.tool_calls) ? row.tool_calls : []));
  const inputCalls = input.tool_calls ?? [];
  const inputItems = deepItems(input);
  if (storedCalls.length !== inputCalls.length) failures.push(`${where}: the stored step holds ${storedCalls.length} call(s) for ${inputCalls.length} written`);
  for (const inputCall of inputCalls) {
    const raw = inputCall?.arguments;
    // A call is named by text ids; one written with an id of another type names no item, so it has no ruling.
    for (const key of ['id', 'result_id']) {
      if ((key === 'id' || (inputCall?.[key] !== undefined && inputCall?.[key] !== null)) && (typeof inputCall?.[key] !== 'string' || inputCall[key] === '')) failures.push(`${where}: no ruling is pinned for a call written with ${key} ${JSON.stringify(inputCall?.[key])}; a call's ids are non-empty text`);
    }
    const matching = storedCalls.filter((call) => call?.id === inputCall?.id);
    if (matching.length !== 1) { failures.push(`${where}: call ${JSON.stringify(inputCall?.id)} is stored ${matching.length} time(s), not once`); continue; }
    const [storedCall] = matching;
    // Argument text written as a string is ruled like a model's: refused texts are stored "]" and flagged, accepted ones
    // as the object they run with; a text no ruling covers fails until one is added.
    if (typeof raw === 'string') {
      const ruled = ruledVerdict(raw);
      if (ruled === undefined) failures.push(`${where}: no ruling is pinned for the raw argument text ${JSON.stringify(raw)} of call ${JSON.stringify(inputCall.id)}; add one to tools/thread-rows/contract.mjs`);
      else if (!ruled.runs && !refused(storedCall)) failures.push(`${where}: call ${JSON.stringify(inputCall.id)} has argument text ${JSON.stringify(raw)} that is refused, so it is stored "]" with arguments_malformed (stored ${exactStringify(storedCall?.arguments)})`);
      else if (ruled.runs && !isDeepStrictEqual(storedCall?.arguments, ruled.with)) failures.push(`${where}: call ${JSON.stringify(inputCall.id)} is stored as the object it runs with, ${exactStringify(ruled.with)} (stored ${exactStringify(storedCall?.arguments)})`);
    }
    // Arguments written as an object are what the call runs with, and are stored as written.
    // Arguments written as anything but text, an object or nothing have no ruling, and fail until one is added.
    else if (raw !== undefined && raw !== null && !isObject(raw)) failures.push(`${where}: no ruling is pinned for arguments of type ${Array.isArray(raw) ? 'list' : typeof raw} written for call ${JSON.stringify(inputCall?.id)}; add one to tools/thread-rows/contract.mjs`);
    else if (!isDeepStrictEqual(storedCall?.arguments, raw ?? {})) failures.push(`${where}: call ${JSON.stringify(inputCall?.id)} is stored with the arguments written, ${exactStringify(raw ?? {})} (stored ${exactStringify(storedCall?.arguments)})`);
    if (!isObject(storedCall)) continue;
    // Every call record, refused or accepted, keeps the tool, result id and reasoning written, and nothing else.
    const label = refused(storedCall) ? 'refused call' : 'call';
    const extra = Object.keys(storedCall).filter((key) => !CALL_KEYS.has(key));
    if (extra.length > 0) failures.push(`${where}: ${label} ${JSON.stringify(inputCall.id)} keeps no field beyond the record's own (${JSON.stringify(extra)})`);
    if (!refused(storedCall) && Object.hasOwn(storedCall, 'arguments_malformed')) failures.push(`${where}: call ${JSON.stringify(inputCall.id)} runs, so it is not marked arguments_malformed`);
    if (storedCall.result_id !== (inputCall.result_id ?? null)) failures.push(`${where}: ${label} ${JSON.stringify(inputCall.id)} keeps the result id written, ${JSON.stringify(inputCall.result_id ?? null)} (stored ${JSON.stringify(storedCall.result_id)})`);
    if (storedCall.name !== inputCall.name) failures.push(`${where}: ${label} ${JSON.stringify(inputCall.id)} keeps the tool written, ${JSON.stringify(inputCall.name)} (stored ${JSON.stringify(storedCall.name)})`);
    for (const key of ['reasoning_id', 'reasoning_summary']) {
      const written = inputCall[key] ?? null;
      if (!isDeepStrictEqual(storedCall[key], written)) failures.push(`${where}: ${label} ${JSON.stringify(inputCall.id)} stores ${key} as written, ${JSON.stringify(written)} (stored ${JSON.stringify(storedCall[key])})`);
    }
    if (!refused(storedCall)) continue;
    const identities = new Set([inputCall.id, inputCall.result_id].filter((value) => typeof value === 'string' && value !== ''));
    const named = namesCall(identities);
    // The raw text the provider sent for this call, in the call and in every item naming it.
    const rawTexts = new Set([raw, ...inputItems.filter(named).flatMap((item) => argumentFields(item).flatMap(([, value]) => strings(value)))]);
    failures.push(...sealedItemFailures(where, inputCall.id, identities, rows));
    failures.push(...leakFailures(where, inputCall.id, rawTexts, rows));
  }
  return failures;
}

// JSON text re-encoded compactly token by token, undefined when the text is not JSON. Whitespace between tokens is
// dropped and each string is re-encoded from the value it decodes to; every number keeps its own digits and every key
// stays, duplicates included, in its order. Stored argument text matches written text when it is the same text, or is
// itself this compact form of the same tokens: a re-encoding is accepted, a collapsed duplicate key or a rounded number
// is not.
const JSON_TOKEN = /\s*("(?:[^"\\\u0000-\u001f]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\]:,])/y;
function compactText(text) {
  if (typeof text !== 'string') return undefined;
  try { JSON.parse(text); } catch { return undefined; }
  let out = '';
  JSON_TOKEN.lastIndex = 0;
  while (JSON_TOKEN.lastIndex < text.length) {
    const at = JSON_TOKEN.lastIndex;
    const match = JSON_TOKEN.exec(text);
    if (match === null) { if (/^\s*$/.test(text.slice(at))) break; return undefined; }
    out += match[1].startsWith('"') ? JSON.stringify(JSON.parse(match[1])) : match[1];
  }
  return out;
}
// Whether JSON text names a key twice in one object (a reader may take either value).
function hasDuplicateKeys(text) {
  if (compactText(text) === undefined) return false;
  const stack = [];
  let previous = null;
  JSON_TOKEN.lastIndex = 0;
  for (let match = JSON_TOKEN.exec(text); match !== null; match = JSON_TOKEN.exec(text)) {
    const token = match[1];
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ':' && stack.at(-1) instanceof Set) {
      if (stack.at(-1).has(previous)) return true;
      stack.at(-1).add(previous);
    }
    previous = token.startsWith('"') ? JSON.parse(token) : previous;
  }
  return false;
}
// The text an accepted call's provider item carries: the text written, or, for an empty text or one naming a key twice,
// the object it is ruled to run with, encoded.
// As { text, object }: object is set when the text is an encoding of the ruled object, which a language may encode in its
// own key order.
const runOf = (text, ruled) => (EMPTY_TEXTS.has(text) || hasDuplicateKeys(text) ? encodedRun(ruled.with) : { text, object: undefined });
const encodedRun = (object) => ({ text: exactStringify(object), object });
// Whether stored argument text carries what a call runs with: the same tokens as its text, or, for an encoded object, any
// compact text naming no key twice that decodes to that object (key order aside).
const carriesRun = (stored, run) => sameArgumentText(stored, run.text)
  || (run.object !== undefined && typeof stored === 'string' && compactText(stored) === stored && !hasDuplicateKeys(stored) && isDeepStrictEqual(exactParse(stored), run.object));
const sameArgumentText = (got, written) => typeof got === 'string' && typeof written === 'string'
  && (got === written || (compactText(got) !== undefined && got === compactText(got) && compactText(got) === compactText(written)));

// Whether a stored value is what a sealing row keeps of the value written. An object that names a refused call (an
// item, or a wrapper whose links name it) is kept with every argument field "]"; an own item nested in it is judged by
// itself. An item naming an accepted call of the row carries, in each argument field, the object that call runs with,
// encoded. Anything else is kept as written, argument text compared by the JSON it encodes.
function keptAsWritten(got, written, context, sealed = false) {
  if (Array.isArray(written)) return Array.isArray(got) && got.length === written.length && written.every((entry, at) => keptAsWritten(got[at], entry, context, sealed));
  // A number, marker or other value is the same value (a marker by its exact decimal, never as an object).
  if (!isObject(written)) return isDeepStrictEqual(got, written);
  if (!isObject(got) || !isDeepStrictEqual(Object.keys(got).sort(), Object.keys(written).sort())) return false;
  const ownItem = isOwnItem(written);
  // An own item is sealed exactly when it names a refused call; inside a sealed wrapper anything else stays sealed.
  if (ownItem || !sealed) sealed = namesCall(context.refusedIds)(written);
  // The texts of the accepted calls this object names: by its own id fields when they name one, else by any link. An
  // object whose id fields name several calls may carry what any of them runs with.
  const byId = context.acceptedRuns.filter(({ ids }) => DIRECT_ID_KEYS.some((key) => ids.has(written[key])));
  const accepted = sealed ? [] : (byId.length > 0 ? byId : context.acceptedRuns.filter(({ ids }) => namesCall(ids)(written))).map(({ run }) => run);
  const carriesAccepted = (stored, value) => accepted.some((run) => (typeof value === 'string' ? carriesRun(stored, run) : isDeepStrictEqual(stored, run.object ?? exactParse(run.text))));
  return Object.keys(written).every((key) => {
    const value = written[key];
    if (ARGUMENT_FIELDS.includes(key)) {
      if (sealed) return got[key] === SEALED;
      if (accepted.length > 0) return carriesAccepted(got[key], value);
      return typeof value === 'string' ? sameArgumentText(got[key], value) : keptAsWritten(got[key], value, context, false);
    }
    if (key === 'function' && isObject(value) && !sealed && accepted.length > 0 && Object.hasOwn(value, 'arguments')) {
      return isObject(got[key]) && isDeepStrictEqual(Object.keys(got[key]).sort(), Object.keys(value).sort())
        && Object.keys(value).every((inner) => (inner === 'arguments' ? carriesAccepted(got[key][inner], value[inner]) : keptAsWritten(got[key][inner], value[inner], context, false)));
    }
    // A nested own item is judged by itself; anything else inside a sealed object is sealed with it.
    const child = isObject(value) && isOwnItem(value);
    return keptAsWritten(got[key], value, context, child ? false : sealed);
  });
}

// On a sealing row, every provider item written is stored in its place (same id, call_id and type), and an item that
// names no refused call is stored exactly as written.
// The approval requests written are stored as written. A row written to bind (bind: true) stores each with what the
// harness binds it to beside it: the tool of the call it names and a sha256 digest of that call's arguments. That the
// digest is the right one is for the harness's own tests and the languages' agreement; here, its form.
function approvalRequestFailures(where, input, stored) {
  const written = input.approval_requests ?? [];
  const kept = stored.tool_approval_requests;
  if (input.bind !== true) return isDeepStrictEqual(kept, written) ? [] : [`${where}: the stored row's approval requests are those written`];
  if (!Array.isArray(kept) || kept.length !== written.length) return [`${where}: the stored row's approval requests are those written, each bound`];
  const failures = [];
  written.forEach((request, at) => {
    const got = kept[at];
    const { harness_call: bound, ...rest } = isObject(got) ? got : {};
    const call = (input.tool_calls ?? []).find((entry) => entry?.id === request?.tool_call_id);
    if (!isObject(got) || !isDeepStrictEqual(rest, request) || !isObject(bound)
      || !isDeepStrictEqual(Object.keys(bound).sort(), ['args_digest', 'tool_name'])
      || call === undefined || bound.tool_name !== call.name || typeof bound.args_digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(bound.args_digest)) {
      failures.push(`${where}: approval request ${at} is stored as written, bound to the tool of the call it names and a sha256 digest of its arguments`);
    }
  });
  return failures;
}

function keptInPlaceFailures(where, input, text) {
  let rows;
  try { rows = exactParse(text); } catch { return []; }
  const failures = [];
  if (!Array.isArray(rows) || rows.length !== 1) failures.push(`${where}: a sealing row stores exactly the one assistant row written (stored ${Array.isArray(rows) ? rows.length : 'none'})`);
  if (!isObject(rows?.[0]) || rows[0].type !== 'assistant') failures.push(`${where}: the row stored is the assistant row written (stored ${exactStringify(rows?.[0])?.slice(0, 80)})`);
  const stored = (Array.isArray(rows) ? rows : []).find((row) => isObject(row) && row.type === 'assistant');
  if (isObject(stored)) {
    if (!isDeepStrictEqual(Object.keys(stored).sort(), [...STORED_ROW_KEYS].sort())) failures.push(`${where}: the stored row has a stored assistant row's keys only (${JSON.stringify(Object.keys(stored))})`);
    if (stored.content !== (input.content ?? '')) failures.push(`${where}: the stored row's content is the content written`);
    failures.push(...approvalRequestFailures(where, input, stored));
    const writtenKeys = Object.keys(input.additional_content ?? {});
    // Kept as an object; an empty one may be stored as an empty list, as PHP encodes it.
    if (!isObject(stored.additional_content) && !(writtenKeys.length === 0 && isDeepStrictEqual(stored.additional_content, []))) failures.push(`${where}: additional_content is stored as an object (stored ${exactStringify(stored.additional_content)})`);
    else if (!isDeepStrictEqual(Object.keys(stored.additional_content).sort(), writtenKeys.sort())) failures.push(`${where}: additional_content holds the keys written and nothing else (${JSON.stringify(Object.keys(stored.additional_content ?? {}))})`);
  }
  // Only the calls core refuses: an item naming an accepted call of the same row is not sealed.
  const refusedIds = new Set((input.tool_calls ?? [])
    .filter((call) => typeof call?.arguments === 'string' && ruledVerdict(call.arguments)?.runs === false)
    .flatMap((call) => [call.id, call.result_id]).filter((value) => typeof value === 'string' && value !== ''));
  // The accepted calls of the row, each with the JSON text of the object it runs with.
  const acceptedRuns = (input.tool_calls ?? []).flatMap((call) => {
    const ids = new Set([call?.id, call?.result_id].filter((value) => typeof value === 'string' && value !== ''));
    if (call?.arguments === undefined || call?.arguments === null || isObject(call?.arguments)) return [{ ids, run: encodedRun(call?.arguments ?? {}) }];
    if (typeof call?.arguments !== 'string') return [];
    const ruled = ruledVerdict(call.arguments);
    return ruled?.runs === true ? [{ ids, run: runOf(call.arguments, ruled) }] : [];
  });
  const context = { refusedIds, acceptedRuns };
  for (const key of Object.keys(input.additional_content ?? {})) {
    const written = input.additional_content[key];
    const kept = stored?.additional_content?.[key];
    // A value that is not a list of items (thinking text, a signature) is kept as written (sealed where it names a
    // refused call).
    if (!Array.isArray(written)) { if (!keptAsWritten(kept, written, context)) failures.push(`${where}: additional_content.${key} is stored as written`); continue; }
    if (!Array.isArray(kept) || kept.length !== written.length) { failures.push(`${where}: every ${key} item written is stored (stored ${Array.isArray(kept) ? kept.length : 'none'} of ${written.length})`); continue; }
    written.forEach((item, at) => {
      const got = kept[at];
      if (!isObject(item)) { if (!keptAsWritten(got, item, context)) failures.push(`${where}: ${key}[${at}] is stored as written`); return; }
      if (!isObject(got) || got.id !== item.id || got.call_id !== item.call_id || got.type !== item.type || got.name !== item.name) failures.push(`${where}: ${key}[${at}] is stored in its place as written (id ${JSON.stringify(item.id)}, type ${JSON.stringify(item.type)})`);
      // An item naming a refused call is stored as written with every argument field, at any depth, "]": nothing is
      // added to it, nested or under another key.
      else if (namesCall(refusedIds)(item)) { if (!keptAsWritten(got, item, context)) failures.push(`${where}: ${key}[${at}] names a refused call, so it is stored as written with every argument field "]" and nothing added`); }
      else if (!keptAsWritten(got, item, context)) failures.push(`${where}: ${key}[${at}] names no refused call, so it is stored as written (an accepted call's item with the object it runs with; argument text compared as the JSON it encodes)`);
    });
  }
  return failures;
}

// What a place row sends: each call id of the placed rows is sent in exactly one call and answered by exactly one result.
function sentOnceFailures(where, place, text) {
  let rows;
  try { rows = exactParse(text); } catch { return [`${where}: the recorded rows are not JSON`]; }
  if (!Array.isArray(rows)) return [`${where}: the recorded rows are a list`];
  const ids = new Set(place.flatMap((row) => (row.tool_calls ?? []).map((call) => call.id)));
  const failures = [];
  for (const id of ids) {
    const sent = rows.flatMap((row) => (isObject(row) && Array.isArray(row.tool_calls) ? row.tool_calls : [])).filter((call) => call?.id === id).length;
    const answered = rows.flatMap((row) => (isObject(row) && Array.isArray(row.tool_results) ? row.tool_results : [])).filter((result) => result?.tool_call_id === id).length;
    if (sent !== 1) failures.push(`${where}: call id ${JSON.stringify(id)} is sent in exactly one call (sent ${sent})`);
    // Sent with the object the written call runs with: its raw text as ruled, or the object as written.
    const written = place.flatMap((row) => row.tool_calls ?? []).find((call) => call.id === id)?.arguments;
    const runsWith = typeof written === 'string' ? ruledVerdict(written)?.with : written;
    for (const call of rows.flatMap((row) => (isObject(row) && Array.isArray(row.tool_calls) ? row.tool_calls : [])).filter((entry) => entry?.id === id)) {
      if (!isObject(call.arguments) || !isDeepStrictEqual(call.arguments, runsWith)) failures.push(`${where}: call id ${JSON.stringify(id)} is sent with the object it runs with, ${exactStringify(runsWith)} (sent ${exactStringify(call.arguments)})`);
    }
    for (const result of rows.flatMap((row) => (isObject(row) && Array.isArray(row.tool_results) ? row.tool_results : [])).filter((entry) => entry?.tool_call_id === id)) {
      if (!isDeepStrictEqual(result.args, runsWith)) failures.push(`${where}: call id ${JSON.stringify(id)}'s result carries the object the call ran with, ${exactStringify(runsWith)} (args ${JSON.stringify(result.args)})`);
    }
    if (answered !== 1) failures.push(`${where}: call id ${JSON.stringify(id)} is answered by exactly one result (answered ${answered})`);
  }
  return failures;
}

// With the case file's own text, each case input is read from it as the rows are, every number at its exact value;
// without it, the input is read again from the document, and one holding an integer beyond 2^53 has no ruling.
export function threadRowsFailures(text) {
  // Read from the case file's own text, so every number is held at its exact value: a document already read with plain
  // JSON has rounded them.
  if (typeof text !== 'string') return ['the thread-rows contract reads the case file text, not a document already read'];
  let document;
  let exactCases;
  try { document = JSON.parse(text); exactCases = exactParse(text).cases; } catch { return ['the case file is not JSON']; }
  // A key named twice is read as its last value here and may be read as its first elsewhere: no ruling.
  if (hasDuplicateKeys(text)) return ['the case file names a key twice in one object'];
  const failures = [];
  const byId = new Map((document.cases ?? []).map((row) => [row.id, row]));
  for (const [id, pin] of PINNED) {
    const row = byId.get(id);
    if (!row) { failures.push(`${id}: a pinned security row is missing`); continue; }
    if (pin.place) {
      if (!isDeepStrictEqual(row.place, pin.place)) failures.push(`${id}: a pinned place row's rows are pinned in tools/thread-rows/contract.mjs and differ`);
      for (const language of LANGUAGES) {
        failures.push(...sentOnceFailures(`${id}/${language}`, row.place, row.rows?.[language]));
        if (typeof row.rows?.[language] === 'string' && hasDuplicateKeys(row.rows[language])) failures.push(`${id}/${language}: the recorded rows name a key twice in one object`);
        let sent;
        try { sent = exactParse(row.rows?.[language]); } catch { sent = undefined; }
        if (!isDeepStrictEqual(sent, pin.sent)) failures.push(`${id}/${language}: the rows sent are pinned in tools/thread-rows/contract.mjs and differ`);
      }
      continue;
    }
    if (row.input?.write !== pin.input.write) failures.push(`${id}: a pinned security row writes ${pin.input.write} (writes ${JSON.stringify(row.input?.write)})`);
    else if (!isDeepStrictEqual(row.input, pin.input)) failures.push(`${id}: a pinned security row's input is pinned in tools/thread-rows/contract.mjs and differs${pin.input.write === 'model_call' && row.input?.arguments !== pin.input.arguments ? ` (raw argument text ${JSON.stringify(pin.input.arguments)}, written ${JSON.stringify(row.input?.arguments)})` : ''}`);
  }
  for (const row of document.cases ?? []) {
    if (!isObject(row.rows)) continue;
    const texts = LANGUAGES.map((language) => row.rows[language]);
    const same = texts.every((text) => typeof text === 'string' && text === texts[0]);
    if (row.agrees !== same) failures.push(`${row.id}: agrees is ${JSON.stringify(same)} for these recordings (${JSON.stringify(row.agrees)}); a row a language did not record never agrees`);
  }
  for (const [at, row] of (document.cases ?? []).entries()) {
    if (!isObject(row.input) || (row.input.write !== 'model_call' && row.input.write !== 'assistant')) continue;
    // The case file is read with plain JSON: an integer beyond 2^53 in it was rounded when read, so what was written is no
    // longer known; anything else is read again as the rows are (-0 as 0).
    const input = exactCases[at].input;
    for (const language of LANGUAGES) {
      const text = row.rows?.[language];
      if (typeof text !== 'string') {
        failures.push(`${row.id}/${language}: no recorded rows; the security checks need every language's own recording`);
        continue;
      }
      let rows;
      try { rows = exactParse(text); } catch { failures.push(`${row.id}/${language}: the recorded rows are not JSON`); continue; }
      // A key named twice is read here as its last value, and may be read elsewhere as its first.
      if (hasDuplicateKeys(text)) { failures.push(`${row.id}/${language}: the recorded rows name a key twice in one object`); continue; }
      const where = `${row.id}/${language}`;
      failures.push(...(input.write === 'model_call' ? modelCallFailures(where, input, rows) : sealFailures(where, input, rows)));
      // Every assistant row written, sealing or not, is stored as written: each item kept in place.
      if (input.write === 'assistant') failures.push(...keptInPlaceFailures(where, input, row.rows[language]));
    }
  }
  for (const id of new Set([...REFUSING.keys(), ...STORED_IDS.keys(), ...EXPECTED_SENT.keys(), ...SENT_COUNTS.keys(), ...EXPECTED_GIVEN.keys()])) {
    const row = byId.get(id);
    if (!row) failures.push(`${id}: a pinned request row is missing`);
    else if (!Array.isArray(row.place) && !isObject(row.in_run)) failures.push(`${id}: a pinned request row is a place or in_run row`);
  }
  const sourceCases = sourceParse(text).cases;
  for (const [id, reasons] of UNRECORDED) for (const language of Object.keys(reasons)) {
    const text = byId.get(id)?.rows?.[language];
    if (text !== null && text !== undefined) failures.push(`${id}/${language}: is recorded, so it is no longer listed as unrecorded in tools/thread-rows/contract.mjs`);
  }
  for (const [at, row] of (document.cases ?? []).entries()) {
    if (!Array.isArray(row.place) && !isObject(row.in_run)) continue;
    const sourceRow = sourceCases[at];
    const given = createHash('sha256').update(sourceStringify(Array.isArray(row.place) ? { place: sourceRow.place } : { in_run: sourceRow.in_run }), 'utf8').digest('hex');
    const pinnedGiven = EXPECTED_GIVEN.get(row.id);
    if (pinnedGiven === undefined) failures.push(`${row.id}: what this row is given is pinned in tools/thread-rows/contract.mjs (sha256 ${given})`);
    else if (given !== pinnedGiven) failures.push(`${row.id}: this row is given the pinned input (sha256 ${pinnedGiven}; written ${given})`);
    for (const language of LANGUAGES) {
      const text = row.rows?.[language];
      // Every place and in_run row is recorded in every language, but for the few listed as not yet recorded in one: those
      // are checked once they are, and never agree until then.
      if (text === null || text === undefined) {
        if (REFUSING.has(row.id)) failures.push(`${row.id}/${language}: this request is refused, recorded as {"refused":${JSON.stringify(REFUSING.get(row.id))}}`);
        else if (!Object.hasOwn(UNRECORDED.get(row.id) ?? {}, language)) failures.push(`${row.id}/${language}: a place or in_run row is recorded in every language`);
        continue;
      }
      let value;
      try { value = exactParse(text); } catch { failures.push(`${row.id}/${language}: the recorded rows are not JSON`); continue; }
      if (hasDuplicateKeys(text)) { failures.push(`${row.id}/${language}: the recorded rows name a key twice in one object`); continue; }
      failures.push(...viewFailures(row, language, value));
      if (!REFUSING.has(row.id) && !STORED_IDS.has(row.id)) {
        const pinned = EXPECTED_SENT.get(row.id);
        const digest = createHash('sha256').update(text, 'utf8').digest('hex');
        if (pinned === undefined) failures.push(`${row.id}/${language}: what this row sends is pinned in tools/thread-rows/contract.mjs (sha256 ${digest})`);
        else if (digest !== pinned) failures.push(`${row.id}/${language}: this row sends the pinned request (sha256 ${pinned}; recorded ${digest})`);
      }
    }
  }
  return failures;
}
