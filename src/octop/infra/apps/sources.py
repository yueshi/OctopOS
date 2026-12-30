"""Runs connector tools for MiniApp external services, data sources, and events.

In-process gateway connectors (``mcp_mode=gateway``) call their Python
adapters directly without an MCP round trip. Remote / internal / stdio MCP
connectors go through an MCP client session using the same connector
credentials agents use (``ConnectorService.mcp_spec_for_instance``).

The synchronous surface (``run`` / ``list_tools`` / ...) stays gateway-only
for existing synchronous callers such as event polling. MiniApp services and
data sources use the async surface (``arun`` / ``alist_tool_meta`` /
``atool_meta``), which also covers MCP connectors.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from octop.infra.connectors.catalog import get_catalog_entry, is_inprocess_gateway
from octop.infra.connectors.custom_mcp import (
    CUSTOM_MCP_KIND,
    parse_synthetic_instance_id,
)
from octop.infra.connectors.gateway.registry import (
    call_gateway_tool,
    mcp_tools_for_kind,
)
from octop.infra.connectors.probe import format_probe_exception
from octop.infra.connectors.service import ConnectorService
from octop.infra.db.repos.connectors import ConnectorRepo
from octop.infra.errors import ErrorCode, OctopError

MCP_MODES = frozenset({"remote", "internal", "stdio"})
_MCP_CONNECT_TIMEOUT_SECONDS = 10.0
_MCP_READ_TIMEOUT_SECONDS = 15.0
_MCP_LIST_TIMEOUT_SECONDS = 15.0
_MCP_CALL_TIMEOUT_SECONDS = 20.0


class ConnectorToolRunner:
    """Calls one tool of one connector instance with that instance's credentials."""

    def __init__(self, *, repo: ConnectorRepo, service: ConnectorService) -> None:
        self._repo = repo
        self._service = service

    # ----- synchronous surface (gateway adapters only) --------------------

    def run(self, *, instance_id: str, tool: str, args: dict[str, Any]) -> str:
        inst = self._repo.get(instance_id)
        if inst is None:
            raise OctopError(ErrorCode.APP_SOURCE_INVALID, f"unknown connector: {instance_id!r}")
        entry = get_catalog_entry(inst.kind)
        if entry is None or not is_inprocess_gateway(entry):
            raise OctopError(
                ErrorCode.APP_SOURCE_INVALID,
                f"connector kind {inst.kind!r} cannot be used as a data source",
            )
        _require_read_only(inst.kind, tool)
        creds = self._service.decrypt(instance_id)
        # ``internal_token`` guards Octop's own MCP bridge; adapters must not see it.
        creds.pop("internal_token", None)
        if not creds and entry.auth_kind != "none":
            raise OctopError(
                ErrorCode.APP_SOURCE_INVALID,
                f"connector instance {instance_id!r} has no usable credentials",
            )
        # A connector with no credential fields is a public read-only source
        # (e.g. an open metadata API); its adapter decides whether it needs a key.
        return call_gateway_tool(inst.kind, creds or {}, tool, args)

    def list_tools(self, instance_id: str) -> list[dict[str, Any]]:
        """Tool metadata for the binding dialog (read-only flag included)."""
        inst = self._repo.get(instance_id)
        if inst is None:
            raise OctopError(ErrorCode.APP_SOURCE_INVALID, f"unknown connector: {instance_id!r}")
        entry = get_catalog_entry(inst.kind)
        if entry is None or not is_inprocess_gateway(entry):
            return []
        return mcp_tools_for_kind(inst.kind)

    def list_tool_meta(self, instance_id: str) -> list[dict[str, Any]]:
        """Normalized tool metadata: name/description/read_only/input_schema.

        ``read_only`` mirrors ``_require_read_only``: only an explicit
        ``readOnlyHint: false`` marks a tool as not read-only.
        """
        normalized: list[dict[str, Any]] = []
        for tool in self.list_tools(instance_id):
            annotations = tool.get("annotations")
            schema = tool.get("inputSchema")
            normalized.append(
                {
                    "name": str(tool.get("name") or ""),
                    "description": str(tool.get("description") or ""),
                    "read_only": not (
                        isinstance(annotations, dict) and annotations.get("readOnlyHint") is False
                    ),
                    "input_schema": dict(schema) if isinstance(schema, dict) else {},
                }
            )
        return normalized

    def tool_meta(self, instance_id: str, tool: str) -> dict[str, Any] | None:
        """One normalized entry, or None when the tool is unknown."""
        for meta in self.list_tool_meta(instance_id):
            if meta["name"] == tool:
                return meta
        return None

    # ----- async surface (gateway adapters + MCP connectors) ---------------

    async def arun(
        self,
        *,
        instance_id: str,
        tool: str,
        args: dict[str, Any],
        owner_user_id: int | None = None,
    ) -> str:
        """Call one tool; MCP connectors are checked read-only before the call."""
        if parse_synthetic_instance_id(instance_id) is not None:
            return await self._arun_mcp(
                instance_id,
                tool,
                args,
                owner_user_id=owner_user_id,
                kind=CUSTOM_MCP_KIND,
            )
        inst = self._repo.get(instance_id)
        if inst is None:
            raise _invalid(f"unknown connector: {instance_id!r}")
        entry = get_catalog_entry(inst.kind)
        if entry is None:
            raise _invalid(f"connector kind {inst.kind!r} cannot be used as a data source")
        if is_inprocess_gateway(entry):
            return await asyncio.to_thread(
                self.run, instance_id=instance_id, tool=tool, args=args
            )
        if entry.mcp_mode not in MCP_MODES:
            raise _invalid(f"connector kind {inst.kind!r} cannot be used as a data source")
        return await self._arun_mcp(
            instance_id, tool, args, owner_user_id=owner_user_id, kind=inst.kind
        )

    async def _arun_mcp(
        self,
        instance_id: str,
        tool: str,
        args: dict[str, Any],
        *,
        owner_user_id: int | None,
        kind: str,
    ) -> str:
        meta = await self.atool_meta(instance_id, tool, owner_user_id=owner_user_id)
        if meta is None:
            raise _invalid(f"unknown tool: {tool!r} for kind {kind!r}")
        if not meta["read_only"]:
            raise _invalid(f"tool {tool!r} is not read-only and cannot back a data source")
        spec = await self._mcp_spec(instance_id, owner_user_id=owner_user_id)
        return await _mcp_call_tool(spec, tool, args)

    async def alist_tool_meta(
        self,
        instance_id: str,
        *,
        owner_user_id: int | None = None,
    ) -> list[dict[str, Any]]:
        """Normalized tool metadata for gateway, catalog MCP, and custom MCP connectors."""
        if parse_synthetic_instance_id(instance_id) is not None:
            spec = await self._mcp_spec(instance_id, owner_user_id=owner_user_id)
            return await _mcp_list_tools(spec)
        inst = self._repo.get(instance_id)
        if inst is None:
            raise _invalid(f"unknown connector: {instance_id!r}")
        entry = get_catalog_entry(inst.kind)
        if entry is None:
            return []
        if is_inprocess_gateway(entry):
            return self.list_tool_meta(instance_id)
        if entry.mcp_mode not in MCP_MODES:
            return []
        spec = await self._mcp_spec(instance_id, owner_user_id=owner_user_id)
        return await _mcp_list_tools(spec)

    async def atool_meta(
        self,
        instance_id: str,
        tool: str,
        *,
        owner_user_id: int | None = None,
    ) -> dict[str, Any] | None:
        """One normalized entry for gateway or MCP connectors."""
        for meta in await self.alist_tool_meta(instance_id, owner_user_id=owner_user_id):
            if meta["name"] == tool:
                return meta
        return None

    async def _mcp_spec(
        self,
        instance_id: str,
        *,
        owner_user_id: int | None = None,
    ) -> dict[str, Any]:
        try:
            spec = await self._service.mcp_spec_for_instance(
                instance_id, owner_user_id=owner_user_id
            )
        except ValueError as exc:
            raise _invalid(str(exc)) from exc
        if spec is None:
            raise _invalid(f"connector instance {instance_id!r} has no usable credentials")
        return spec


# Events / older callers import the gateway-only name.
GatewayToolRunner = ConnectorToolRunner


def _invalid(message: str) -> OctopError:
    return OctopError(ErrorCode.APP_SOURCE_INVALID, message)


@asynccontextmanager
async def _mcp_session(spec: dict[str, Any]) -> AsyncIterator[Any]:
    """Open an initialized MCP ``ClientSession`` for one connector spec."""
    from mcp import ClientSession

    transport = str(spec.get("transport") or "").lower()
    raw_headers = spec.get("headers")
    headers = (
        {str(key): str(value) for key, value in raw_headers.items()}
        if isinstance(raw_headers, dict)
        else None
    )
    timeouts: dict[str, Any] = {
        "timeout": _MCP_CONNECT_TIMEOUT_SECONDS,
        "sse_read_timeout": _MCP_READ_TIMEOUT_SECONDS,
    }
    factory = spec.get("httpx_client_factory")
    if callable(factory):
        # Internal HTTPS MCP (loopback with a public-name cert) skips hostname checks.
        timeouts["httpx_client_factory"] = factory

    if transport in ("http", "streamable_http"):
        from mcp.client.streamable_http import streamablehttp_client

        async with (
            streamablehttp_client(
                str(spec.get("url") or ""), headers=headers, **timeouts
            ) as streams,
            ClientSession(streams[0], streams[1]) as session,
        ):
            await session.initialize()
            yield session
        return
    if transport == "sse":
        from mcp.client.sse import sse_client

        async with (
            sse_client(str(spec.get("url") or ""), headers=headers, **timeouts) as (
                read,
                write,
            ),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            yield session
        return
    if transport == "stdio":
        from mcp.client.stdio import StdioServerParameters, stdio_client

        from octop.infra.connectors.custom_mcp import sanitize_stdio_env

        raw_env = spec.get("env")
        env = (
            sanitize_stdio_env({str(k): str(v) for k, v in raw_env.items()})
            if isinstance(raw_env, dict)
            else {}
        )
        params = StdioServerParameters(
            command=str(spec.get("command") or ""),
            args=[str(item) for item in (spec.get("args") or [])],
            env=env or None,
        )
        async with (
            stdio_client(params) as (read, write),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            yield session
        return
    raise _invalid(f"unsupported MCP transport: {transport or 'missing'!r}")


def _normalize_mcp_tool(tool: Any) -> dict[str, Any]:
    annotations = getattr(tool, "annotations", None)
    read_only_hint = getattr(annotations, "readOnlyHint", None) if annotations is not None else None
    schema = getattr(tool, "inputSchema", None)
    return {
        "name": str(getattr(tool, "name", "") or ""),
        "description": str(getattr(tool, "description", "") or ""),
        "read_only": read_only_hint is not False,
        "input_schema": dict(schema) if isinstance(schema, dict) else {},
    }


def _mcp_failure(action: str, exc: BaseException) -> OctopError:
    return _invalid(f"MCP {action} failed: {format_probe_exception(exc)}")


async def _mcp_list_tools(spec: dict[str, Any]) -> list[dict[str, Any]]:
    try:
        async with asyncio.timeout(_MCP_LIST_TIMEOUT_SECONDS):
            async with _mcp_session(spec) as session:
                listed = await session.list_tools()
    except OctopError:
        raise
    except TimeoutError as exc:
        raise _invalid("MCP tool list timed out") from exc
    except Exception as exc:  # noqa: BLE001 - MCP transports raise ExceptionGroup
        raise _mcp_failure("tool list", exc) from exc
    tools = [_normalize_mcp_tool(tool) for tool in getattr(listed, "tools", None) or []]
    allowed = spec.get("allowed_tools")
    if isinstance(allowed, (list, tuple)):
        permitted = {str(name) for name in allowed}
        tools = [tool for tool in tools if tool["name"] in permitted]
    return tools


def _mcp_tool_text(result: Any) -> str:
    texts: list[str] = []
    for item in getattr(result, "content", None) or []:
        text = item.get("text") if isinstance(item, dict) else getattr(item, "text", None)
        if isinstance(text, str) and text.strip():
            texts.append(text.strip())
    if texts:
        return "\n".join(texts)
    structured = getattr(result, "structuredContent", None)
    if structured is not None:
        return json.dumps(structured, ensure_ascii=False)
    return ""


def _apply_tool_arg_aliases(spec: dict[str, Any], tool: str, args: dict[str, Any]) -> dict[str, Any]:
    aliases_map = spec.get("tool_arg_aliases")
    aliases = aliases_map.get(tool) if isinstance(aliases_map, dict) else None
    if not isinstance(aliases, dict) or not aliases:
        return args
    return {str(aliases.get(key, key)): value for key, value in args.items()}


async def _mcp_call_tool(spec: dict[str, Any], tool: str, args: dict[str, Any]) -> str:
    clean_args = _apply_tool_arg_aliases(spec, tool, args)
    try:
        async with asyncio.timeout(_MCP_CALL_TIMEOUT_SECONDS):
            async with _mcp_session(spec) as session:
                result = await session.call_tool(tool, clean_args)
    except OctopError:
        raise
    except TimeoutError as exc:
        raise _invalid(f"MCP tool call timed out: {tool!r}") from exc
    except Exception as exc:  # noqa: BLE001 - MCP transports raise ExceptionGroup
        raise _mcp_failure("tool call", exc) from exc
    if getattr(result, "isError", False):
        detail = _mcp_tool_text(result) or f"tool {tool!r} failed"
        raise _invalid(detail)
    return _mcp_tool_text(result)


def _require_read_only(kind: str, tool: str) -> None:
    """Refuse tools that explicitly declare ``readOnlyHint: false``.

    Gateway tools carry no annotations today; the flag is enforced when a
    connector starts declaring it, and the binding UI warns for unannotated
    tools (per the design).
    """
    for tool_meta in mcp_tools_for_kind(kind):
        if str(tool_meta.get("name") or "") != tool:
            continue
        annotations = tool_meta.get("annotations")
        if isinstance(annotations, dict) and annotations.get("readOnlyHint") is False:
            raise OctopError(
                ErrorCode.APP_SOURCE_INVALID,
                f"tool {tool!r} is not read-only and cannot back a data source",
            )
        return
    raise OctopError(ErrorCode.APP_SOURCE_INVALID, f"unknown tool: {tool!r} for kind {kind!r}")
