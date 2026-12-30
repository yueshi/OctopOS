"""Real MCP transport coverage for MiniApp connector calls.

The unit tests mock ``_mcp_list_tools`` / ``_mcp_call_tool``; this file drives
``sources._mcp_session`` against an actual MCP server over streamable HTTP and
stdio, covering the handshake, annotations, and ``call_tool`` result handling.
"""

from __future__ import annotations

import json
import socket
import sys
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from octop.infra.apps import sources
from octop.infra.errors import ErrorCode, OctopError

STDIO_SERVER = Path(__file__).resolve().parents[1] / "fixtures" / "mcp_echo_stdio.py"


def _build_server(name: str, *, port: int = 0) -> object:
    from mcp.server.fastmcp import FastMCP
    from mcp.types import ToolAnnotations

    server = FastMCP(name, host="127.0.0.1", port=port)

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True))
    def echo(text: str) -> str:
        """Echo text back as JSON."""
        return json.dumps({"echo": text})

    @server.tool(annotations=ToolAnnotations(readOnlyHint=False))
    def write_row(value: str) -> str:
        """Pretend write tool."""
        return "written"

    return server


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture
def streamable_http_url() -> Iterator[str]:
    import uvicorn

    port = _free_port()
    server = _build_server("miniapp-test-http", port=port)
    app = server.streamable_http_app()  # type: ignore[attr-defined]
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    uv = uvicorn.Server(config)
    thread = threading.Thread(target=uv.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 15
    while not uv.started and time.monotonic() < deadline:
        time.sleep(0.05)
    assert uv.started, "uvicorn MCP test server did not start"
    try:
        yield f"http://127.0.0.1:{port}/mcp"
    finally:
        uv.should_exit = True
        thread.join(timeout=5)


async def test_streamable_http_list_and_call(streamable_http_url: str) -> None:
    spec = {"transport": "http", "url": streamable_http_url}

    meta = await sources._mcp_list_tools(spec)
    by_name = {item["name"]: item for item in meta}
    assert set(by_name) == {"echo", "write_row"}
    assert by_name["echo"]["read_only"] is True
    assert by_name["write_row"]["read_only"] is False
    assert "text" in by_name["echo"]["input_schema"].get("properties", {})

    output = await sources._mcp_call_tool(spec, "echo", {"text": "hi"})
    assert json.loads(output) == {"echo": "hi"}

    # Unknown tool surfaces as APP_SOURCE_INVALID rather than an MCP error.
    with pytest.raises(OctopError) as exc:
        await sources._mcp_call_tool(spec, "no_such_tool", {})
    assert exc.value.code is ErrorCode.APP_SOURCE_INVALID


async def test_stdio_list_and_call() -> None:
    spec = {
        "transport": "stdio",
        "command": sys.executable,
        "args": [str(STDIO_SERVER)],
    }

    meta = await sources._mcp_list_tools(spec)
    by_name = {item["name"]: item for item in meta}
    assert set(by_name) == {"echo", "write_row"}
    assert by_name["echo"]["read_only"] is True
    assert by_name["write_row"]["read_only"] is False

    output = await sources._mcp_call_tool(spec, "echo", {"text": "hello"})
    assert json.loads(output) == {"echo": "hello"}
