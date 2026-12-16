The MCP frame header corpus runs each package's real framing path on server and
tool names chosen the way an attacker would choose them, and compares the header
line the three languages write. `result` columns are native execution output.
`prediction` was written from the escaping rule before any implementation ran,
and agreement cannot override a failed prediction.

Run `node tools/mcp-frame-header.mjs php --check`, then `ts` and `py`. The entry
point validates the closed schema and the semantic contract before loading an
SDK. `--record` rewrites only that language's column and the `agrees` flag.

Inputs: `PRISM_MCP_AUTOLOAD` names the PHP installation's autoloader,
`PRISM_MCP_TS_DIST` a TypeScript build (default: the sibling
`prism-mcp-ts/dist/index.js`), and `PRISM_MCP_PY_SRC` a Python source tree
(default: the installed `prism_mcp`). `PRISM_MCP_PHP_BINARY` and
`PRISM_MCP_PY_BINARY` override the interpreters. These are operator choices,
never values taken from a fixture.

Names are code point lists, so a lone surrogate can be written down. PHP receives
a surrogate as its three-byte encoding, the only form in which it can reach PHP:
its JSON decoder refuses one on the wire. A high surrogate written directly
before a low one is refused by the contract, because that is one character in
TypeScript and Python and two in PHP.

PHP refuses stray HTTP, TypeScript refuses fetch, and Python fences DNS and
connect. The body of a frame and the text PHP's ToolCallFailed puts before it
are outside this corpus.
