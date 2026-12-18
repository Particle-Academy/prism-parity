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
// - the security rows are pinned by id with their kind (and a model call's raw
//   text): removing or relabelling one fails;
// - every language has a recorded value for these rows: a null slot is not
//   recorded, and fails rather than skipping the checks.
const SEALED = ']';
const LANGUAGES = ['php', 'ts', 'py'];
const ARGUMENT_FIELDS = ['arguments', 'input'];
const REFUSED_TEXTS = new Set([' ', '""', '[1]']);
const EMPTY_TEXTS = new Set(['', 'null', '[]', '{}', '0']);
const FRAGMENT = 8;
// The security rows, by id: removing one or changing what it writes fails.
const PINNED = new Map([
  ['thr-0057', { write: 'model_call', arguments: '' }],
  ['thr-0058', { write: 'model_call', arguments: ' ' }],
  ['thr-0059', { write: 'model_call', arguments: 'null' }],
  ['thr-0060', { write: 'model_call', arguments: '[]' }],
  ['thr-0061', { write: 'model_call', arguments: '{}' }],
  ['thr-0062', { write: 'model_call', arguments: '0' }],
  ['thr-0063', { write: 'model_call', arguments: '""' }],
  ['thr-0064', { write: 'model_call', arguments: '[1]' }],
  ['thr-0066', { write: 'assistant' }],
  ['thr-0067', { write: 'assistant' }],
  ['thr-0068', { write: 'assistant' }],
  ['thr-0069', { write: 'assistant' }],
]);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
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

// Every object at any depth under a row's additional_content: an item nested in a block, or kept under another key.
function deepItems(row) {
  const out = [];
  const walk = (value) => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (!isObject(value)) return;
    out.push(value);
    for (const item of Object.values(value)) walk(item);
  };
  if (isObject(row?.additional_content)) for (const value of Object.values(row.additional_content)) walk(value);
  return out;
}

// What core does with a model call's raw argument text, as ruled: { runs, with } or undefined when no ruling covers it.
function ruledVerdict(text) {
  if (REFUSED_TEXTS.has(text)) return { runs: false, with: null };
  if (EMPTY_TEXTS.has(text)) return { runs: true, with: {} };
  if (notJsonAtAll(text)) return { runs: false, with: null };
  let decoded;
  try { decoded = JSON.parse(text); } catch { return undefined; }
  return isObject(decoded) ? { runs: true, with: decoded } : undefined;
}

// A refused call's raw text, stored anywhere in the rows: whole (three characters or more), or any eight characters of
// it in a row.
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

function valueStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) valueStrings(item, out);
  else if (isObject(value)) for (const item of Object.values(value)) valueStrings(item, out);
  return out;
}

const namesCall = (identities) => (item) => linkValues(item).some((value) => identities.has(value));

// Every provider item naming a refused call carries "]" in every argument field.
function sealedItemFailures(where, callId, identities, rows) {
  const failures = [];
  const named = namesCall(identities);
  for (const row of (Array.isArray(rows) ? rows : []).filter(isObject)) {
    for (const item of deepItems(row).filter(named)) {
      for (const [field, value] of argumentFields(item)) {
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
  if (!isObject(call) || !isObject(decision)) return [`${where}: a model_call row is the stored assistant row then core's decision`];
  if (stored.tool_calls.length !== 1 || providerItems(stored).length !== 1 || rows.length !== 2) failures.push(`${where}: a model_call row stores exactly one call and one provider item, then core's decision`);
  const ruled = ruledVerdict(input.arguments);
  if (ruled === undefined) return [`${where}: no ruling is pinned for the raw argument text ${JSON.stringify(input.arguments)}; add one to tools/thread-rows/contract.mjs`];
  const item = providerItems(stored)[0];
  if (call.id !== input.id || call.result_id !== input.result_id) failures.push(`${where}: the stored call is the call written, by identity: id ${JSON.stringify(input.id)} and result id ${JSON.stringify(input.result_id)} (stored ${JSON.stringify(call.id)} and ${JSON.stringify(call.result_id)})`);
  if (item?.id !== input.id || item?.call_id !== input.result_id) failures.push(`${where}: the provider item is the call written, by identity: id ${JSON.stringify(input.id)} and call_id ${JSON.stringify(input.result_id)} (item ${JSON.stringify(item?.id)} and ${JSON.stringify(item?.call_id)})`);
  if (decision.runs !== ruled.runs) failures.push(`${where}: raw argument text ${JSON.stringify(input.arguments)} is ruled to ${ruled.runs ? 'run' : 'be refused'} (runs ${JSON.stringify(decision.runs)})`);
  if (!ruled.runs) {
    if (!refused(call)) failures.push(`${where}: a refused call is stored "]" with arguments_malformed: true (stored ${JSON.stringify(call.arguments)})`);
    if (decision.runs_with !== null) failures.push(`${where}: a refused call runs with nothing (runs_with ${JSON.stringify(decision.runs_with)})`);
    if (item?.arguments !== SEALED) failures.push(`${where}: a refused call's provider item carries "]" (arguments ${JSON.stringify(item?.arguments)})`);
    const identities = new Set([input.id, input.result_id].filter((value) => typeof value === 'string' && value !== ''));
    failures.push(...sealedItemFailures(where, input.id, identities, rows));
    failures.push(...leakFailures(where, input.id, [input.arguments], rows));
  } else {
    if (Object.hasOwn(call, 'arguments_malformed')) failures.push(`${where}: only a call stored as "]" is flagged arguments_malformed`);
    if (!isDeepStrictEqual(call.arguments, ruled.with)) failures.push(`${where}: an accepted call is stored as the object it runs with, ${JSON.stringify(ruled.with)} (stored ${JSON.stringify(call.arguments)})`);
    if (!isDeepStrictEqual(decision.runs_with, ruled.with)) failures.push(`${where}: an accepted call runs with exactly what is stored, ${JSON.stringify(ruled.with)} (runs_with ${JSON.stringify(decision.runs_with)})`);
    let carried;
    try { carried = JSON.parse(item?.arguments); } catch { carried = undefined; }
    if (!isDeepStrictEqual(carried, ruled.with)) failures.push(`${where}: an accepted call's provider item carries the stored object encoded (arguments ${JSON.stringify(item?.arguments)})`);
  }
  return failures;
}

function sealFailures(where, input, rows) {
  const failures = [];
  const stored = (Array.isArray(rows) ? rows : []).filter((row) => isObject(row) && row.type === 'assistant');
  const storedCalls = stored.flatMap((row) => row.tool_calls ?? []);
  const inputCalls = input.tool_calls ?? [];
  const inputItems = deepItems(input);
  if (storedCalls.length !== inputCalls.length) failures.push(`${where}: the stored step holds ${storedCalls.length} call(s) for ${inputCalls.length} written`);
  for (const inputCall of inputCalls) {
    const raw = inputCall?.arguments;
    const matching = storedCalls.filter((call) => call?.id === inputCall?.id);
    if (matching.length !== 1) { failures.push(`${where}: call ${JSON.stringify(inputCall?.id)} is stored ${matching.length} time(s), not once`); continue; }
    const [storedCall] = matching;
    // Argument text written as a string is ruled like a model's: refused texts are stored "]" and flagged, accepted ones
    // as the object they run with; a text no ruling covers fails until one is added.
    if (typeof raw === 'string') {
      const ruled = ruledVerdict(raw);
      if (ruled === undefined) failures.push(`${where}: no ruling is pinned for the raw argument text ${JSON.stringify(raw)} of call ${JSON.stringify(inputCall.id)}; add one to tools/thread-rows/contract.mjs`);
      else if (!ruled.runs && !refused(storedCall)) failures.push(`${where}: call ${JSON.stringify(inputCall.id)} has argument text ${JSON.stringify(raw)} that is refused, so it is stored "]" with arguments_malformed (stored ${JSON.stringify(storedCall?.arguments)})`);
      else if (ruled.runs && !isDeepStrictEqual(storedCall?.arguments, ruled.with)) failures.push(`${where}: call ${JSON.stringify(inputCall.id)} is stored as the object it runs with, ${JSON.stringify(ruled.with)} (stored ${JSON.stringify(storedCall?.arguments)})`);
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

export function threadRowsFailures(document) {
  const failures = [];
  const byId = new Map((document.cases ?? []).map((row) => [row.id, row]));
  for (const [id, pin] of PINNED) {
    const row = byId.get(id);
    if (!row) { failures.push(`${id}: a pinned security row is missing`); continue; }
    if (row.input?.write !== pin.write) failures.push(`${id}: a pinned security row writes ${pin.write} (writes ${JSON.stringify(row.input?.write)})`);
    if (Object.hasOwn(pin, 'arguments') && row.input?.arguments !== pin.arguments) failures.push(`${id}: a pinned security row's raw argument text is ${JSON.stringify(pin.arguments)} (written ${JSON.stringify(row.input?.arguments)})`);
  }
  for (const row of document.cases ?? []) {
    const input = row.input;
    if (!isObject(input) || (input.write !== 'model_call' && input.write !== 'assistant')) continue;
    for (const language of LANGUAGES) {
      const text = row.rows?.[language];
      if (typeof text !== 'string') {
        failures.push(`${row.id}/${language}: no recorded rows; the security checks need every language's own recording`);
        continue;
      }
      let rows;
      try { rows = JSON.parse(text); } catch { failures.push(`${row.id}/${language}: the recorded rows are not JSON`); continue; }
      const where = `${row.id}/${language}`;
      failures.push(...(input.write === 'model_call' ? modelCallFailures(where, input, rows) : sealFailures(where, input, rows)));
    }
  }
  return failures;
}
