"""Minimal stdio MCP server used by the transport tests."""

from __future__ import annotations

import json

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

server = FastMCP("miniapp-test-stdio")


@server.tool(annotations=ToolAnnotations(readOnlyHint=True))
def echo(text: str) -> str:
    """Echo text back as JSON."""
    return json.dumps({"echo": text})


@server.tool(annotations=ToolAnnotations(readOnlyHint=False))
def write_row(value: str) -> str:
    """Pretend write tool."""
    return "written"


if __name__ == "__main__":
    server.run(transport="stdio")
