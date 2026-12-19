The MCP frame header corpus runs each package's real framing path on server and
tool names that carry header syntax, controls and ill-formed text, and compares the header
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

Names are code point lists, so a lone surrogate can be written down. PHP holds
bytes and cannot hold a lone surrogate, so a row whose name holds one also gives
PHP its own ill-formed UTF-8 bytes (`php_server_hex`, `php_tool_hex`), chosen so
that all three languages are owed the same header: each lone surrogate and each
maximal subpart of an ill-formed sequence becomes one U+FFFD. The contract
requires those bytes whenever a name holds a lone surrogate and refuses them when
they are well-formed. A high surrogate written directly before a low one is
refused by the contract, because TypeScript reads that pair as one character, so
the same list would not be the same input in every language.

PHP refuses stray HTTP, TypeScript refuses fetch, and Python fences DNS and
connect. The body of a frame and the text PHP's ToolCallFailed puts before it
are outside this corpus.
