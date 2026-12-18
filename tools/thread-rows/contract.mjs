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
//   field (an item, in any row, names the call by id, call_id, tool_use_id or
//   tool_call_id), and no stored string or object key contains the raw text,
//   or any eight characters of it in a row;
// - every language has a recorded value for these rows: a null slot is not
//   recorded, and fails rather than skipping the checks.
const SEALED = ']';
const LANGUAGES = ['php', 'ts', 'py'];
const ARGUMENT_FIELDS = ['arguments', 'input'];
const REFUSED_TEXTS = new Set([' ', '""', '[1]']);
const EMPTY_TEXTS = new Set(['', 'null', '[]', '{}', '0']);
const LINKS = ['id', 'call_id', 'tool_use_id', 'tool_call_id'];
const FRAGMENT = 8;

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

// Every provider item naming a refused call carries "]" in every argument field.
function sealedItemFailures(where, callId, identities, rows) {
  const failures = [];
  const named = (item) => LINKS.some((link) => typeof item[link] === 'string' && identities.has(item[link]));
  for (const row of (Array.isArray(rows) ? rows : []).filter(isObject)) {
    for (const item of providerItems(row).filter(named)) {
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
  const ruled = ruledVerdict(input.arguments);
  if (ruled === undefined) return [`${where}: no ruling is pinned for the raw argument text ${JSON.stringify(input.arguments)}; add one to tools/thread-rows/contract.mjs`];
  const item = providerItems(stored)[0];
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
  const inputItems = providerItems(input);
  for (const [index, inputCall] of (input.tool_calls ?? []).entries()) {
    const raw = inputCall?.arguments;
    const storedCall = stored.flatMap((row) => row.tool_calls ?? [])[index];
    if (notJsonAtAll(raw) && !refused(storedCall)) {
      failures.push(`${where}: call ${JSON.stringify(inputCall.id)} has argument text that is not JSON, so it is stored "]" with arguments_malformed (stored ${JSON.stringify(storedCall?.arguments)})`);
    }
    if (!refused(storedCall)) continue;
    const identities = new Set([inputCall.id, inputCall.result_id].filter((value) => typeof value === 'string' && value !== ''));
    const named = (item) => LINKS.some((link) => typeof item[link] === 'string' && identities.has(item[link]));
    // The raw text the provider sent for this call, in the call and in every item naming it.
    const rawTexts = new Set([raw, ...inputItems.filter(named).flatMap((item) => argumentFields(item).flatMap(([, value]) => strings(value)))]);
    failures.push(...sealedItemFailures(where, inputCall.id, identities, rows));
    failures.push(...leakFailures(where, inputCall.id, rawTexts, rows));
  }
  return failures;
}

export function threadRowsFailures(document) {
  const failures = [];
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
