"""Native frame header observations. The event loop starts before the network fence."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import socket
import sys
from unittest.mock import patch

if os.environ.get("PRISM_MCP_PY_SRC"):
    sys.path.insert(0, str(Path(os.environ["PRISM_MCP_PY_SRC"]).resolve()))

from prism_mcp import Client, TrustPolicy


def from_code_points(points):
    # chr() keeps a surrogate code point lone, as JavaScript does; the contract
    # refuses a high surrogate written directly before a low one.
    return "".join(chr(point) for point in points)


async def observe(document):
    rows = []
    with patch.object(socket, "getaddrinfo", side_effect=AssertionError("Unexpected MCP DNS")), patch.object(socket.socket, "connect", side_effect=AssertionError("Unexpected MCP network")):
        for entry in document["cases"]:
            given = entry["given"]
            if given["kind"] != "header":
                raise ValueError("Unknown frame header operation.")
            name = from_code_points(given["tool"])

            async def transport(request, name=name, failed=given["isError"]):
                if request.method == "tools/list":
                    return {"tools": [{"name": name, "description": "Owned fixture", "inputSchema": {"type": "object", "properties": {}}}]}
                return {"content": [{"type": "text", "text": "payload"}], "isError": failed}

            client = Client(from_code_points(given["server"]), transport, TrustPolicy.allowing_every_tool())
            [tool] = await client.list_tools()
            result = await client.call_tool(tool)
            rows.append({"id": entry["id"], "text": result.text, "isError": result.is_error})
    return rows


# Bytes in and out are UTF-8 JSON with every non-ASCII character escaped, so a
# lone surrogate survives the trip and Windows code pages never touch it.
sys.stdout.write(json.dumps(asyncio.run(observe(json.loads(sys.stdin.buffer.read())))) + "\n")
