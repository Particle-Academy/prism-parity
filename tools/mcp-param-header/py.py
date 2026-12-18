"""Native parameter header observations. No network is reachable while it runs."""
from __future__ import annotations

import json
import os
from pathlib import Path
import socket
import sys
from unittest.mock import patch

if os.environ.get("PRISM_MCP_PY_SRC"):
    sys.path.insert(0, str(Path(os.environ["PRISM_MCP_PY_SRC"]).resolve()))

from prism_mcp import McpError, MirroredParameters

# One tool whose single property `v` is mirrored into Mcp-Param-V, typed as the
# row says. The argument is parsed from its JSON text here, the way the client
# receives a model's arguments.
TOOL = "mirror_probe"


def schema_for(kind):
    return {"type": "object", "properties": {"v": {"type": kind, "x-mcp-header": "V"}}}


def observe(document):
    rows = []
    with patch.object(socket, "getaddrinfo", side_effect=AssertionError("Unexpected MCP DNS")), patch.object(socket.socket, "connect", side_effect=AssertionError("Unexpected MCP network")):
        for entry in document["cases"]:
            given = entry["given"]
            if given["kind"] != "mirror":
                raise ValueError("Unknown parameter header operation.")
            try:
                headers = MirroredParameters.from_schema(TOOL, schema_for(given["type"])).headers_for(
                    json.loads('{"v":' + given["value_json"] + "}")
                )
                outcome = {"header": headers.get("Mcp-Param-V")}
            except McpError as error:
                outcome = {"refused": error.code}
            except Exception as error:  # noqa: BLE001 - any other failure fails its row
                outcome = {"error": str(error)}
            rows.append({"id": entry["id"], "outcome": outcome})
    return rows


# Bytes in and out are UTF-8 JSON with every non-ASCII character escaped, so
# Windows code pages never touch them.
sys.stdout.write(json.dumps(observe(json.loads(sys.stdin.buffer.read()))) + "\n")
