import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// A code point list as a JavaScript string. Lone surrogates stay lone: the
// contract refuses a high surrogate written directly before a low one.
const fromCodePoints = (points) => points.map((point) => point <= 0xFFFF ? String.fromCharCode(point) : String.fromCodePoint(point)).join('');

export async function observe(document, modulePath) {
  const sdk = await import(pathToFileURL(resolve(modulePath)));
  const rows = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => { throw Error('Unexpected MCP observer network'); };
  try {
    for (const entry of document.cases) {
      const given = entry.given;
      if (given.kind !== 'header') throw Error('Unknown frame header operation.');
      const client = new sdk.Client({
        server: fromCodePoints(given.server),
        trust: sdk.TrustPolicy.allowingEveryTool(),
        transport: async (request) => request.method === 'tools/list'
          ? { tools: [{ name: fromCodePoints(given.tool), description: 'Owned fixture', inputSchema: { type: 'object', properties: {} } }] }
          : { content: [{ type: 'text', text: 'payload' }], isError: given.isError },
      });
      const [tool] = await client.listTools();
      const result = await client.callTool(tool);
      rows.push({ id: entry.id, text: result.text, isError: result.isError });
    }
  } finally { globalThis.fetch = previousFetch; }
  return rows;
}
