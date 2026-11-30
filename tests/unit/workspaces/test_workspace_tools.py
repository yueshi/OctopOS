"""Agent-facing shared workspace tools: caller identity, ACL, versioning."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import build_shared_services
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.files import WorkspaceFileService
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import WorkspaceService
from octop.infra.workspaces.tools import build_workspace_file_tools


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    owner_id = services.user_repo.create(username="owner", password_hash="h", role="user")
    member_id = services.user_repo.create(username="member", password_hash="h", role="user")
    outsider_id = services.user_repo.create(username="outsider", password_hash="h", role="user")
    workspaces = WorkspaceService(services)
    team = workspaces.create_team(owner_id, "Team")
    WorkspaceMemberService(workspaces).add_member(
        team.workspace_id,
        actor_user_id=owner_id,
        target_user_id=member_id,
        role="member",
    )
    return {
        "services": services,
        "owner_id": owner_id,
        "member_id": member_id,
        "outsider_id": outsider_id,
        "team": team,
        "workspaces": workspaces,
        "files": WorkspaceFileService(services, team),
    }


def _configure(monkeypatch: pytest.MonkeyPatch, configurable: dict[str, Any]) -> None:
    monkeypatch.setattr(
        "octop.infra.workspaces.tool_identity.get_config",
        lambda: {"configurable": configurable},
    )


def _tool(tools: list[Any], name: str) -> Any:
    return next(tool for tool in tools if tool.name == name)


async def _call(tools: list[Any], name: str, **kwargs: Any) -> dict[str, Any]:
    raw = await _tool(tools, name).ainvoke(kwargs)
    return json.loads(raw)


async def test_member_can_list_read_write_and_delete(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    member_id = int(world["member_id"])
    team = world["team"]
    _configure(monkeypatch, {"user": str(member_id)})
    tools = build_workspace_file_tools(services=world["services"], workspace_id=team.workspace_id)

    listed = await _call(tools, "workspace_files_list")
    assert listed["entries"] == []

    written = await _call(tools, "workspace_files_write", path="docs/plan.md", content="# plan")
    assert written["version"] == 1
    assert written["path"] == "docs/plan.md"

    overwrite = await _call(tools, "workspace_files_write", path="docs/plan.md", content="blind")
    assert "requires If-Match" in overwrite["error"]

    updated = await _call(
        tools,
        "workspace_files_write",
        path="docs/plan.md",
        content="# plan v2",
        expected_version=1,
    )
    assert updated["version"] == 2

    read = await _call(tools, "workspace_files_read", path="docs/plan.md")
    assert read["content"] == "# plan v2"
    assert read["version"] == 2

    deleted = await _call(tools, "workspace_files_delete", path="docs/plan.md", expected_version=2)
    assert deleted["deleted"] is True


async def test_non_member_is_denied(world: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    _configure(monkeypatch, {"user": str(world["outsider_id"])})
    tools = build_workspace_file_tools(
        services=world["services"], workspace_id=world["team"].workspace_id
    )

    result = await _call(tools, "workspace_files_list")
    assert "not an active member" in result["error"]


async def test_personal_workspace_has_no_shared_tools(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    owner_id = int(world["owner_id"])
    personal = world["workspaces"].ensure_personal_workspace(owner_id)
    assert personal is not None
    _configure(monkeypatch, {"user": str(owner_id)})
    tools = build_workspace_file_tools(
        services=world["services"], workspace_id=personal.workspace_id
    )

    result = await _call(tools, "workspace_files_list")
    assert "personal space" in result["error"]


async def test_read_cap_rejects_large_files(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    owner_id = int(world["owner_id"])
    await world["files"].write(
        "big.txt",
        b"x" * (256 * 1024 + 1),
        expected_version=None,
        actor_user_id=owner_id,
    )
    _configure(monkeypatch, {"user": str(owner_id)})
    tools = build_workspace_file_tools(
        services=world["services"], workspace_id=world["team"].workspace_id
    )

    result = await _call(tools, "workspace_files_read", path="big.txt")
    assert "larger than" in result["error"]


async def test_im_group_chat_is_denied(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _configure(
        monkeypatch,
        {
            "user": str(world["owner_id"]),
            "octop_source": "feishu/chat01",
            "octop_chat_type": "group",
            "octop_identity_verified": True,
            "octop_sender_user_id": str(world["owner_id"]),
        },
    )
    tools = build_workspace_file_tools(
        services=world["services"], workspace_id=world["team"].workspace_id
    )

    result = await _call(tools, "workspace_files_list")
    assert "private chats" in result["error"]


async def test_im_verified_sender_is_the_actor(
    world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    member_id = int(world["member_id"])
    _configure(
        monkeypatch,
        {
            "user": str(world["owner_id"]),
            "octop_source": "feishu/chat01",
            "octop_chat_type": "dm",
            "octop_identity_verified": True,
            "octop_sender_user_id": str(member_id),
        },
    )
    tools = build_workspace_file_tools(
        services=world["services"], workspace_id=world["team"].workspace_id
    )

    written = await _call(tools, "workspace_files_write", path="from-im.txt", content="hi")
    assert written["version"] == 1
