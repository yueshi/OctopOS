"""Unit tests for the gateway-backed external tool runner."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.apps import sources
from octop.infra.apps.sources import GatewayToolRunner
from octop.infra.connectors.service import ConnectorService
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.connectors import ConnectorRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.errors import ErrorCode, OctopError

FAKE_TOOLS: list[dict[str, Any]] = [
    {"name": "map_search", "description": "Search places", "inputSchema": {"type": "object"}},
    {
        "name": "map_route",
        "description": "Plan a route",
        "inputSchema": {},
        "annotations": {"readOnlyHint": False},
    },
]


@pytest.fixture
def runner_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[GatewayToolRunner, ConnectorRepo]:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO users(id,username,password_hash,role,created_at) VALUES (1,'alice','x','user',1)"
        )
    repo = ConnectorRepo(pool)
    repo.create(
        instance_id="conn1",
        user_id=1,
        kind="baidu-map",
        display_name="Map",
        mcp_server_name="baidu_map__conn1",
    )
    repo.create(
        instance_id="conn2",
        user_id=1,
        kind="qcc",
        display_name="QCC",
        mcp_server_name="qcc__conn2",
    )
    service = ConnectorService(
        repo=repo,
        secret_repo=SecretRepo(pool),
        settings_repo=SettingsRepo(pool),
        config=OctopConfig(),
    )
    service.encrypt_and_store(instance_id="conn1", payload={"api_key": "map-key"})

    monkeypatch.setattr("octop.infra.apps.sources.mcp_tools_for_kind", lambda kind: FAKE_TOOLS)
    return GatewayToolRunner(repo=repo, service=service), repo


def _assert_code(exc: pytest.ExceptionInfo[OctopError], code: ErrorCode) -> None:
    assert exc.value.code == code


def test_run_calls_gateway_with_decrypted_creds(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, _repo = runner_env
    seen: dict[str, Any] = {}

    def fake_call(kind: str, creds: dict[str, Any], tool: str, args: dict[str, Any]) -> str:
        seen.update({"kind": kind, "creds": creds, "tool": tool, "args": args})
        return '[{"name": "West Lake"}]'

    monkeypatch.setattr("octop.infra.apps.sources.call_gateway_tool", fake_call)
    output = runner.run(instance_id="conn1", tool="map_search", args={"q": "lake"})
    assert output == '[{"name": "West Lake"}]'
    assert seen["kind"] == "baidu-map"
    assert seen["creds"] == {"api_key": "map-key", "instance_id": "conn1"}
    assert seen["tool"] == "map_search"


def test_run_rejects_unknown_instance_and_non_gateway(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
) -> None:
    runner, _repo = runner_env
    with pytest.raises(OctopError) as exc:
        runner.run(instance_id="missing", tool="map_search", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)

    # qcc is an internal-HTTP connector, not callable in-process.
    with pytest.raises(OctopError) as exc:
        runner.run(instance_id="conn2", tool="anything", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


def test_run_rejects_unread_only_and_unknown_tools(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, _repo = runner_env
    with pytest.raises(OctopError) as exc:
        runner.run(instance_id="conn1", tool="map_route", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)

    with pytest.raises(OctopError) as exc:
        runner.run(instance_id="conn1", tool="no_such_tool", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


def test_run_rejects_instance_without_creds(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
) -> None:
    runner, repo = runner_env
    repo.create(
        instance_id="conn3",
        user_id=1,
        kind="baidu-map",
        display_name="Map 2",
        mcp_server_name="baidu_map__conn3",
    )
    with pytest.raises(OctopError) as exc:
        runner.run(instance_id="conn3", tool="map_search", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


def test_list_tools_and_normalization(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
) -> None:
    runner, _repo = runner_env

    # Non-gateway kinds list nothing (and do not raise) for the binding dialog.
    assert runner.list_tools("conn2") == []
    assert runner.list_tool_meta("conn2") == []
    assert runner.tool_meta("conn2", "anything") is None

    meta = runner.list_tool_meta("conn1")
    assert [item["name"] for item in meta] == ["map_search", "map_route"]
    assert meta[0]["read_only"] is True
    assert meta[0]["input_schema"] == {"type": "object"}
    assert meta[1]["read_only"] is False

    assert runner.tool_meta("conn1", "map_search") == meta[0]
    assert runner.tool_meta("conn1", "nope") is None

    with pytest.raises(OctopError) as exc:
        runner.list_tools("missing")
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


def _add_github_instance(repo: ConnectorRepo, instance_id: str = "gh1") -> None:
    repo.create(
        instance_id=instance_id,
        user_id=1,
        kind="github",
        display_name="GitHub",
        mcp_server_name=f"github__{instance_id}",
    )


def _patch_spec(runner: GatewayToolRunner, spec: dict[str, Any] | None) -> Any:
    async def fake_spec(
        instance_id: str, *, owner_user_id: int | None = None
    ) -> dict[str, Any] | None:
        del instance_id, owner_user_id
        return spec

    return fake_spec


async def test_arun_mcp_connector_uses_spec_and_checks_read_only(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, repo = runner_env
    _add_github_instance(repo)
    spec = {"transport": "http", "url": "https://mcp.example/mcp"}
    monkeypatch.setattr(runner._service, "mcp_spec_for_instance", _patch_spec(runner, spec))

    async def fake_list(_spec: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            {
                "name": "search_repos",
                "description": "Search",
                "read_only": True,
                "input_schema": {"type": "object"},
            },
            {
                "name": "create_issue",
                "description": "Write",
                "read_only": False,
                "input_schema": {},
            },
        ]

    monkeypatch.setattr(sources, "_mcp_list_tools", fake_list)
    seen: dict[str, Any] = {}

    async def fake_call(spec_arg: dict[str, Any], tool: str, args: dict[str, Any]) -> str:
        seen.update({"spec": spec_arg, "tool": tool, "args": args})
        return '[{"name": "octop"}]'

    monkeypatch.setattr(sources, "_mcp_call_tool", fake_call)

    output = await runner.arun(instance_id="gh1", tool="search_repos", args={"q": "octop"})
    assert output == '[{"name": "octop"}]'
    assert seen["spec"] == spec and seen["tool"] == "search_repos"
    assert seen["args"] == {"q": "octop"}

    with pytest.raises(OctopError) as exc:
        await runner.arun(instance_id="gh1", tool="create_issue", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)

    with pytest.raises(OctopError) as exc:
        await runner.arun(instance_id="gh1", tool="missing_tool", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


async def test_arun_mcp_requires_usable_spec(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, repo = runner_env
    _add_github_instance(repo)
    monkeypatch.setattr(
        runner._service, "mcp_spec_for_instance", _patch_spec(runner, None)
    )
    with pytest.raises(OctopError) as exc:
        await runner.arun(instance_id="gh1", tool="search_repos", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


async def test_arun_gateway_delegates_to_adapter(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, repo = runner_env
    monkeypatch.setattr(
        sources,
        "call_gateway_tool",
        lambda kind, creds, tool, args: '[{"name": "West Lake"}]',
    )
    assert await runner.arun(instance_id="conn1", tool="map_search", args={"q": "lake"}) == (
        '[{"name": "West Lake"}]'
    )

    repo.create(
        instance_id="custom1",
        user_id=1,
        kind="custom-mcp",
        display_name="Custom",
        mcp_server_name="custom1",
    )
    with pytest.raises(OctopError) as exc:
        await runner.arun(instance_id="custom1", tool="anything", args={})
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


async def test_alist_tool_meta_covers_mcp_and_unsupported_kinds(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, repo = runner_env
    _add_github_instance(repo)
    repo.create(
        instance_id="custom1",
        user_id=1,
        kind="custom-mcp",
        display_name="Custom",
        mcp_server_name="custom1",
    )
    monkeypatch.setattr(
        runner._service,
        "mcp_spec_for_instance",
        _patch_spec(runner, {"transport": "http", "url": "https://mcp.example/mcp"}),
    )

    async def fake_list(_spec: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            {
                "name": "search_repos",
                "description": "Search",
                "read_only": True,
                "input_schema": {"type": "object"},
            }
        ]

    monkeypatch.setattr(sources, "_mcp_list_tools", fake_list)

    meta = await runner.alist_tool_meta("gh1")
    assert meta[0]["name"] == "search_repos" and meta[0]["read_only"] is True
    assert await runner.atool_meta("gh1", "search_repos") == meta[0]
    assert await runner.atool_meta("gh1", "nope") is None

    # Unknown catalog kinds (custom-mcp) list nothing and do not raise.
    assert await runner.alist_tool_meta("custom1") == []
    # Gateway connectors still use the static adapter list.
    assert [item["name"] for item in await runner.alist_tool_meta("conn1")] == [
        "map_search",
        "map_route",
    ]


async def test_mcp_list_tools_normalizes_and_filters(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listed = SimpleNamespace(
        tools=[
            SimpleNamespace(
                name="read_page",
                description="Read",
                inputSchema={"type": "object"},
                annotations=SimpleNamespace(readOnlyHint=True),
            ),
            SimpleNamespace(
                name="write_page",
                description="Write",
                inputSchema={},
                annotations=SimpleNamespace(readOnlyHint=False),
            ),
            SimpleNamespace(
                name="unannotated",
                description="",
                inputSchema=None,
                annotations=None,
            ),
        ]
    )

    class _Session:
        async def list_tools(self) -> Any:
            return listed

    @asynccontextmanager
    async def fake_session(_spec: dict[str, Any]) -> Any:
        yield _Session()

    monkeypatch.setattr(sources, "_mcp_session", fake_session)

    meta = await sources._mcp_list_tools(
        {"transport": "http", "url": "x", "allowed_tools": ["read_page", "write_page"]}
    )
    assert [item["name"] for item in meta] == ["read_page", "write_page"]
    assert meta[0]["read_only"] is True and meta[1]["read_only"] is False
    assert meta[0]["input_schema"] == {"type": "object"}

    unfiltered = await sources._mcp_list_tools({"transport": "http", "url": "x"})
    assert [item["name"] for item in unfiltered] == ["read_page", "write_page", "unannotated"]
    assert unfiltered[2]["read_only"] is True
    assert unfiltered[2]["input_schema"] == {}


async def test_mcp_call_tool_text_error_and_structured_content(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    results: dict[str, Any] = {}

    class _Session:
        async def call_tool(self, tool: str, args: dict[str, Any]) -> Any:
            del tool, args
            return results["value"]

    @asynccontextmanager
    async def fake_session(_spec: dict[str, Any]) -> Any:
        yield _Session()

    monkeypatch.setattr(sources, "_mcp_session", fake_session)
    spec = {"transport": "http"}

    results["value"] = SimpleNamespace(
        isError=False, content=[SimpleNamespace(text='{"a": 1}')], structuredContent=None
    )
    assert await sources._mcp_call_tool(spec, "t", {}) == '{"a": 1}'

    results["value"] = SimpleNamespace(
        isError=True, content=[SimpleNamespace(text="boom")], structuredContent=None
    )
    with pytest.raises(OctopError) as exc:
        await sources._mcp_call_tool(spec, "t", {})
    assert "boom" in exc.value.message

    results["value"] = SimpleNamespace(
        isError=False, content=[], structuredContent={"ok": True}
    )
    assert await sources._mcp_call_tool(spec, "t", {}) == '{"ok": true}'


def test_tool_arg_aliases_are_applied() -> None:
    spec = {"tool_arg_aliases": {"manage.search_file": {"query": "search_key"}}}
    assert sources._apply_tool_arg_aliases(
        spec, "manage.search_file", {"query": "x", "limit": 1}
    ) == {"search_key": "x", "limit": 1}
    assert sources._apply_tool_arg_aliases(spec, "other", {"query": "x"}) == {"query": "x"}


async def test_mcp_session_rejects_unknown_transport() -> None:
    with pytest.raises(OctopError) as exc:
        async with sources._mcp_session({"transport": "ftp"}):
            pass
    _assert_code(exc, ErrorCode.APP_SOURCE_INVALID)


async def test_custom_mcp_id_runs_through_mcp_helpers(
    runner_env: tuple[GatewayToolRunner, ConnectorRepo],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner, _repo = runner_env
    spec = {"transport": "streamable_http", "url": "https://mcp.example/mcp"}
    seen: dict[str, Any] = {}

    async def fake_spec(instance_id: str, *, owner_user_id: int | None = None) -> Any:
        seen.update({"instance_id": instance_id, "owner_user_id": owner_user_id})
        return spec

    monkeypatch.setattr(runner._service, "mcp_spec_for_instance", fake_spec)

    async def fake_list(spec_arg: dict[str, Any]) -> list[dict[str, Any]]:
        del spec_arg
        return [
            {
                "name": "read_note",
                "description": "Read",
                "read_only": True,
                "input_schema": {},
            }
        ]

    monkeypatch.setattr(sources, "_mcp_list_tools", fake_list)
    called: dict[str, Any] = {}

    async def fake_call(spec_arg: dict[str, Any], tool: str, args: dict[str, Any]) -> str:
        called.update({"spec": spec_arg, "tool": tool, "args": args})
        return "[]"

    monkeypatch.setattr(sources, "_mcp_call_tool", fake_call)

    meta = await runner.alist_tool_meta("custom:notes", owner_user_id=7)
    assert [item["name"] for item in meta] == ["read_note"]
    assert seen == {"instance_id": "custom:notes", "owner_user_id": 7}

    output = await runner.arun(
        instance_id="custom:notes", tool="read_note", args={"id": 1}, owner_user_id=7
    )
    assert output == "[]"
    assert called["tool"] == "read_note" and called["args"] == {"id": 1}
    assert called["spec"] == spec
