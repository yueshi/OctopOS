"""Workspace memory service and agent tools: dedupe, PII, roles, archive."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import SharedServices, build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces import memory as memory_module
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.memory import WorkspaceMemoryService
from octop.infra.workspaces.memory_tools import build_workspace_memory_tools
from octop.infra.workspaces.service import WorkspaceService


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    owner_id = services.user_repo.create(username="owner", password_hash="h", role="user")
    member_id = services.user_repo.create(username="member", password_hash="h", role="user")
    viewer_id = services.user_repo.create(username="viewer", password_hash="h", role="user")
    outsider_id = services.user_repo.create(username="outsider", password_hash="h", role="user")
    workspaces = WorkspaceService(services)
    team = workspaces.create_team(owner_id, "Team")
    member_service = WorkspaceMemberService(workspaces)
    member_service.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=member_id, role="member"
    )
    member_service.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=viewer_id, role="viewer"
    )
    return {
        "services": services,
        "workspaces": workspaces,
        "team": team,
        "owner_id": owner_id,
        "member_id": member_id,
        "viewer_id": viewer_id,
        "outsider_id": outsider_id,
        "service": WorkspaceMemoryService(services, team),
    }


@pytest.fixture(autouse=True)
def _no_semantic_index(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory_module, "_index_for_workspace", lambda *_a, **_k: None)


async def test_add_search_dedupe_and_roles(world: dict[str, Any]) -> None:
    service: WorkspaceMemoryService = world["service"]
    owner_id = int(world["owner_id"])
    member_id = int(world["member_id"])
    viewer_id = int(world["viewer_id"])

    created = service.add(
        actor_user_id=owner_id,
        content="客户等级规则：年采购超过 100 万为 A 级",
        summary="客户分级",
    )
    assert created["entry_id"].startswith("wmem_")
    assert (
        service.search(actor_user_id=viewer_id, query="客户等级")[0]["entry_id"]
        == created["entry_id"]
    )

    duplicate = service.add(
        actor_user_id=member_id,
        content="客户等级规则：年采购超过 100 万为 A 级",
    )
    assert duplicate["entry_id"] == created["entry_id"]
    assert duplicate["deduplicated"] is True

    member_entry = service.add(
        actor_user_id=member_id,
        content="member fact about pricing",
    )
    with pytest.raises(OctopError) as exc:
        service.delete(actor_user_id=viewer_id, entry_id=member_entry["entry_id"])
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN
    with pytest.raises(OctopError) as exc:
        service.delete(actor_user_id=member_id, entry_id=created["entry_id"])
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN
    service.delete(actor_user_id=member_id, entry_id=member_entry["entry_id"])
    assert service.search(actor_user_id=owner_id, query="member fact") == []


async def test_pii_is_masked_or_hidden_by_role(world: dict[str, Any]) -> None:
    service: WorkspaceMemoryService = world["service"]
    owner_id = int(world["owner_id"])
    member_id = int(world["member_id"])
    viewer_id = int(world["viewer_id"])

    entry = service.add(
        actor_user_id=member_id,
        content="客户电话 13800138000，优先回访",
    )
    assert entry["pii"] is True
    assert entry["status"] == "needs_review"
    service.review(actor_user_id=owner_id, entry_id=entry["entry_id"], status="active")

    owner_view = service.search(actor_user_id=owner_id, query="客户电话")
    assert "13800138000" in owner_view[0]["content"]
    assert owner_view[0]["pii_masked"] is False

    member_view = service.search(actor_user_id=member_id, query="客户电话")
    assert "13800138000" not in member_view[0]["content"]
    assert member_view[0]["pii_masked"] is True

    assert service.search(actor_user_id=viewer_id, query="客户电话") == []
    listed, _ = service.list_entries(actor_user_id=viewer_id)
    assert listed == []

    reviewed = service.review(actor_user_id=owner_id, entry_id=entry["entry_id"], status="active")
    assert reviewed["status"] == "active"


async def test_archived_workspace_is_read_only(world: dict[str, Any]) -> None:
    service: WorkspaceMemoryService = world["service"]
    owner_id = int(world["owner_id"])
    team = world["team"]
    created = service.add(actor_user_id=owner_id, content="archived fact")
    world["workspaces"].archive(team.workspace_id, actor_user_id=owner_id)

    with pytest.raises(OctopError) as exc:
        service.add(actor_user_id=owner_id, content="new fact")
    assert exc.value.code is ErrorCode.WORKSPACE_ARCHIVED
    assert (
        service.search(actor_user_id=owner_id, query="archived fact")[0]["entry_id"]
        == created["entry_id"]
    )


async def test_semantic_index_and_reindex(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    deprecated: list[str] = []

    class FakeMemory:
        def create_atom(self, content: str, **kwargs: Any) -> tuple[Any, Any, bool]:
            return SimpleNamespace(id="atom_1"), None, True

        def deprecate_atom(self, atom_id: str, **kwargs: Any) -> bool:
            deprecated.append(atom_id)
            return True

    monkeypatch.setattr(
        memory_module,
        "_index_for_workspace",
        lambda *_a, **_k: FakeMemory(),
    )
    service: WorkspaceMemoryService = world["service"]
    owner_id = int(world["owner_id"])
    entry = service.add(actor_user_id=owner_id, content="indexed fact")
    assert entry["atom_id"] == "atom_1"
    service.delete(actor_user_id=owner_id, entry_id=entry["entry_id"])
    assert deprecated == ["atom_1"]


def _configure_tool(monkeypatch: pytest.MonkeyPatch, configurable: dict[str, Any]) -> None:
    monkeypatch.setattr(
        "octop.infra.workspaces.tool_identity.get_config",
        lambda: {"configurable": configurable},
    )


def _tool(tools: list[Any], name: str) -> Any:
    return next(tool for tool in tools if tool.name == name)


async def test_memory_tools_use_caller_identity_and_background_denies_writes(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    services: SharedServices = world["services"]
    team = world["team"]
    member_id = int(world["member_id"])
    viewer_id = int(world["viewer_id"])
    _configure_tool(monkeypatch, {"user": str(member_id)})
    tools = build_workspace_memory_tools(
        services=services,
        workspace_id=team.workspace_id,
        agent_id="agent01",
    )
    added = json.loads(
        await _tool(tools, "workspace_memory_add").ainvoke({"content": "tool fact alpha"})
    )
    assert added["entry_id"].startswith("wmem_")

    _configure_tool(monkeypatch, {"user": str(viewer_id)})
    found = json.loads(await _tool(tools, "workspace_memory_search").ainvoke({"query": "alpha"}))
    assert found["entries"][0]["entry_id"] == added["entry_id"]

    _configure_tool(
        monkeypatch,
        {"user": str(member_id), "octop_background": True},
    )
    denied = json.loads(
        await _tool(tools, "workspace_memory_add").ainvoke({"content": "background fact"})
    )
    assert "background" in denied["error"]

    _configure_tool(monkeypatch, {"user": str(world["outsider_id"])})
    outsider = json.loads(await _tool(tools, "workspace_memory_search").ainvoke({"query": "alpha"}))
    assert "member" in outsider["error"]


async def test_export_and_cleanup(world: dict[str, Any]) -> None:
    service: WorkspaceMemoryService = world["service"]
    owner_id = int(world["owner_id"])
    viewer_id = int(world["viewer_id"])
    exported = service.add(actor_user_id=owner_id, content="exportable fact")
    deprecated = service.add(actor_user_id=owner_id, content="old fact")
    service.review(actor_user_id=owner_id, entry_id=deprecated["entry_id"], status="deprecated")
    with world["services"].db.transaction() as conn:
        conn.execute(
            "UPDATE workspace_memory_entries SET updated_at = 1 WHERE entry_id = ?",
            (deprecated["entry_id"],),
        )

    payload = service.export_entries(actor_user_id=owner_id)
    assert payload["format"] == "octop-workspace-memory-v1"
    assert {item["entry_id"] for item in payload["entries"]} == {
        exported["entry_id"],
        deprecated["entry_id"],
    }
    viewer_payload = service.export_entries(actor_user_id=viewer_id)
    assert {item["entry_id"] for item in viewer_payload["entries"]} == {
        exported["entry_id"],
        deprecated["entry_id"],
    }

    preview = service.cleanup(actor_user_id=owner_id, older_than_days=1, dry_run=True)
    assert preview["candidates"] == 1
    assert preview["entry_ids"] == [deprecated["entry_id"]]

    deleted = service.cleanup(actor_user_id=owner_id, older_than_days=1, dry_run=False)
    assert deleted["deleted"] == 1
    assert service.search(actor_user_id=owner_id, query="old fact") == []


async def test_memory_entry_quota(world: dict[str, Any], monkeypatch) -> None:
    from octop.infra.workspaces import memory as memory_module

    service: WorkspaceMemoryService = world["service"]
    owner_id = int(world["owner_id"])
    monkeypatch.setattr(memory_module, "MAX_WORKSPACE_MEMORY_ENTRIES", 1)
    service.add(actor_user_id=owner_id, content="one")
    with pytest.raises(OctopError) as exc:
        service.add(actor_user_id=owner_id, content="two")
    assert exc.value.code is ErrorCode.WORKSPACE_QUOTA_EXCEEDED
