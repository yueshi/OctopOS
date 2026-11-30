"""Workspace-shared board audience and per-reader tile filtering."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.apps.boards import BoardService
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import WorkspaceService


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    owner = services.user_repo.create(username="owner", password_hash="h", role="user")
    member = services.user_repo.create(username="member", password_hash="h", role="user")
    outsider = services.user_repo.create(username="outsider", password_hash="h", role="user")
    team = WorkspaceService(services).create_team(owner, "Boards")
    WorkspaceMemberService(WorkspaceService(services)).add_member(
        team.workspace_id, actor_user_id=owner, target_user_id=member, role="member"
    )
    agent_id = "agent_board"
    services.agent_repo.create(
        agent_id=agent_id, user_id=owner, name="Bot", workspace_id=team.workspace_id
    )
    shared_app = services.light_app_repo.create(
        agent_id=agent_id,
        owner_user_id=owner,
        name="Shared app",
        workspace_id=team.workspace_id,
    )
    private_app = services.light_app_repo.create(
        agent_id=agent_id,
        owner_user_id=owner,
        name="Private app",
    )
    service = BoardService(
        board_repo=services.light_app_board_repo,
        app_repo=services.light_app_repo,
        workspace_repo=services.workspace_repo,
    )
    board = service.create(user_id=owner, name="Team board")
    service.set_layout(
        board.board_id,
        user_id=owner,
        is_admin=False,
        items=[
            {"app_id": shared_app.app_id, "x": 0, "y": 0, "w": 4, "h": 4},
            {"app_id": private_app.app_id, "x": 4, "y": 0, "w": 4, "h": 4},
        ],
        expected_version=board.version,
    )
    return {
        "services": services,
        "owner": owner,
        "member": member,
        "outsider": outsider,
        "team": team,
        "service": service,
        "board_id": board.board_id,
        "shared_app": shared_app.app_id,
        "private_app": private_app.app_id,
    }


def test_share_filters_inaccessible_tiles(world: dict[str, Any]) -> None:
    service: BoardService = world["service"]
    shared = service.share(
        world["board_id"],
        user_id=world["owner"],
        is_admin=False,
        workspace_id=world["team"].workspace_id,
    )
    assert shared.visibility == "workspace"
    assert shared.workspace_id == world["team"].workspace_id

    member_view = service.get(world["board_id"], user_id=world["member"], is_admin=False)
    assert [item["app_id"] for item in member_view.layout["items"]] == [world["shared_app"]]
    owner_view = service.get(world["board_id"], user_id=world["owner"], is_admin=False)
    assert {item["app_id"] for item in owner_view.layout["items"]} == {
        world["shared_app"],
        world["private_app"],
    }

    listed = service.list_workspace_boards(world["team"].workspace_id, world["member"])
    assert [board.board_id for board in listed] == [world["board_id"]]
    assert [item["app_id"] for item in listed[0].layout["items"]] == [world["shared_app"]]

    with pytest.raises(OctopError) as exc:
        service.get(world["board_id"], user_id=world["outsider"], is_admin=False)
    assert exc.value.code is ErrorCode.BOARD_FORBIDDEN
    with pytest.raises(OctopError) as exc:
        service.list_workspace_boards(world["team"].workspace_id, world["outsider"])
    assert exc.value.code is ErrorCode.BOARD_FORBIDDEN

    with pytest.raises(OctopError) as exc:
        service.unshare(world["board_id"], user_id=world["member"], is_admin=False)
    assert exc.value.code is ErrorCode.BOARD_FORBIDDEN
    private = service.unshare(world["board_id"], user_id=world["owner"], is_admin=False)
    assert private.visibility == "private"
    with pytest.raises(OctopError):
        service.get(world["board_id"], user_id=world["member"], is_admin=False)


def test_private_board_is_invisible_to_workspace(world: dict[str, Any]) -> None:
    service: BoardService = world["service"]
    with pytest.raises(OctopError):
        service.get(world["board_id"], user_id=world["member"], is_admin=False)
    assert service.list_workspace_boards(world["team"].workspace_id, world["member"]) == []


def test_archived_workspace_blocks_new_shares_but_stays_readable(
    world: dict[str, Any],
) -> None:
    service: BoardService = world["service"]
    team_id = world["team"].workspace_id
    service.share(
        world["board_id"],
        user_id=world["owner"],
        is_admin=False,
        workspace_id=team_id,
    )
    WorkspaceService(world["services"]).archive(team_id, actor_user_id=world["owner"])

    assert [
        item["app_id"]
        for item in service.get(world["board_id"], user_id=world["member"], is_admin=False).layout[
            "items"
        ]
    ] == [world["shared_app"]]

    with pytest.raises(OctopError) as exc:
        service.share(
            world["board_id"],
            user_id=world["owner"],
            is_admin=False,
            workspace_id=team_id,
        )
    assert exc.value.code is ErrorCode.WORKSPACE_ARCHIVED
