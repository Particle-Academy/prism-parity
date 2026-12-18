import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// One tool whose single property `v` is mirrored into Mcp-Param-V, typed as
// the row says. The argument is parsed from its JSON text here, the way the
// client receives a model's arguments.
const TOOL = 'mirror_probe';
const schemaFor = (type) => ({ type: 'object', properties: { v: { type, 'x-mcp-header': 'V' } } });

export async function observe(document, modulePath) {
  const sdk = await import(pathToFileURL(resolve(modulePath)));
  const rows = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => { throw Error('Unexpected MCP observer network'); };
  try {
    for (const entry of document.cases) {
      const given = entry.given;
      if (given.kind !== 'mirror') throw Error('Unknown parameter header operation.');
      let outcome;
      try {
        const headers = sdk.MirroredParameters.fromSchema(TOOL, schemaFor(given.type))
          .headersFor(JSON.parse(`{"v":${given.value_json}}`));
        outcome = { header: headers['Mcp-Param-V'] ?? null };
      } catch (error) {
        outcome = error instanceof sdk.McpError ? { refused: error.code } : { error: String(error?.message ?? error) };
      }
      rows.push({ id: entry.id, outcome });
    }
  } finally { globalThis.fetch = previousFetch; }
  return rows;
}
