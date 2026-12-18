The MCP parameter header corpus runs each package's own MirroredParameters on
one tool whose single property `v` carries `x-mcp-header`, and compares the
`Mcp-Param-V` header the three languages build for the same argument.
`result` columns are native execution output, and agreement cannot override a
failed prediction.

Run `node tools/mcp-param-header.mjs php --check`, then `ts` and `py`. The entry
point validates the closed schema and the semantic contract before loading an
SDK. `--record` rewrites only that language's column and the `agrees` flag.

Inputs: `PRISM_MCP_AUTOLOAD` names the PHP installation's autoloader,
`PRISM_MCP_TS_DIST` a TypeScript build (default: the sibling
`prism-mcp-ts/dist/index.js`), and `PRISM_MCP_PY_SRC` a Python source tree
(default: the installed `prism_mcp`). `PRISM_MCP_PHP_BINARY` and
`PRISM_MCP_PY_BINARY` override the interpreters. These are operator choices,
never values taken from a fixture.

Arguments are JSON text (`value_json`), and each language decodes it with its
own JSON decoder, so `3.0`, `-0.0`, `1.5e+300` and integers beyond 2^53 reach
each language as written. A row whose outcome differs by language carries
`prediction_by_language` and a `divergence` note saying why; every other row has
one `prediction` for all three.

`import-vectors.mjs` builds `cases.json` from the reference's vectors file and
refuses a file that does not hash to the sha256 it is given. It keeps each
value's exact source text, so no number is re-encoded on the way in. Result
columns start empty and are filled only by `--record`.

PHP is given no transport, TypeScript refuses fetch, and Python fences DNS and
connect.
