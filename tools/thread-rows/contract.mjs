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
// - argument text that is not JSON at all (and not blank) never runs;
// - a refused call's raw argument text is stored nowhere: every provider item
//   naming the call (by its id or its result id) carries "]" in every argument
//   field, and no stored string contains the raw text.
const SEALED = ']';
const LANGUAGES = ['php', 'ts', 'py'];
const ARGUMENT_FIELDS = ['arguments', 'input'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const refused = (call) => call?.arguments === SEALED && call?.arguments_malformed === true;

function notJsonAtAll(text) {
  if (typeof text !== 'string' || text.trim() === '') return false;
  try { JSON.parse(text); return false; } catch { return true; }
}

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (isObject(value)) for (const item of Object.values(value)) strings(item, out);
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

function modelCallFailures(where, input, rows) {
  const failures = [];
  const [stored, decision] = Array.isArray(rows) ? rows : [];
  const call = stored?.tool_calls?.[0];
  if (!isObject(call) || !isObject(decision)) return [`${where}: a model_call row is the stored assistant row then core's decision`];
  const item = providerItems(stored)[0];
  if (refused(call)) {
    if (decision.runs !== false) failures.push(`${where}: a call stored refused must not run (runs ${JSON.stringify(decision.runs)})`);
    if (decision.runs_with !== null) failures.push(`${where}: a call stored refused runs with nothing (runs_with ${JSON.stringify(decision.runs_with)})`);
    if (item?.arguments !== SEALED) failures.push(`${where}: a refused call's provider item carries "]" (arguments ${JSON.stringify(item?.arguments)})`);
  } else {
    if (Object.hasOwn(call, 'arguments_malformed')) failures.push(`${where}: only a call stored as "]" is flagged arguments_malformed`);
    if (!isObject(call.arguments)) failures.push(`${where}: an accepted call is stored as the object it runs with (stored ${JSON.stringify(call.arguments)})`);
    if (decision.runs !== true) failures.push(`${where}: a call stored accepted runs (runs ${JSON.stringify(decision.runs)})`);
    if (!isDeepStrictEqual(decision.runs_with, call.arguments)) failures.push(`${where}: an accepted call runs with exactly what is stored (runs_with ${JSON.stringify(decision.runs_with)}, stored ${JSON.stringify(call.arguments)})`);
    let carried;
    try { carried = JSON.parse(item?.arguments); } catch { carried = undefined; }
    if (!isDeepStrictEqual(carried, call.arguments)) failures.push(`${where}: an accepted call's provider item carries the stored object encoded (arguments ${JSON.stringify(item?.arguments)})`);
  }
  if (notJsonAtAll(input.arguments) && !refused(call)) failures.push(`${where}: argument text that is not JSON (${JSON.stringify(input.arguments)}) must never run`);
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
    const named = (item) => identities.has(item.id) || identities.has(item.call_id);
    // The raw text the provider sent for this call, in the call and in every item naming it.
    const rawTexts = new Set([raw, ...inputItems.filter(named).flatMap((item) => argumentFields(item).flatMap(([, value]) => strings(value)))]
      .filter((text) => typeof text === 'string' && text.length >= 3));
    for (const row of stored) {
      for (const item of providerItems(row).filter(named)) {
        for (const [field, value] of argumentFields(item)) {
          if (value !== SEALED) failures.push(`${where}: item ${JSON.stringify(item.id)} names refused call ${JSON.stringify(inputCall.id)}, so its ${field} is "]" (stored ${JSON.stringify(value)})`);
        }
      }
    }
    for (const text of strings(rows)) {
      for (const rawText of rawTexts) {
        if (text.includes(rawText)) failures.push(`${where}: the raw argument text of refused call ${JSON.stringify(inputCall.id)} is stored (${JSON.stringify(rawText)})`);
      }
    }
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
      if (typeof text !== 'string') continue;
      let rows;
      try { rows = JSON.parse(text); } catch { failures.push(`${row.id}/${language}: the recorded rows are not JSON`); continue; }
      const where = `${row.id}/${language}`;
      failures.push(...(input.write === 'model_call' ? modelCallFailures(where, input, rows) : sealFailures(where, input, rows)));
    }
  }
  return failures;
}
