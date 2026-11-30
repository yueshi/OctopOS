"""MiniApp ACL overlay: workspace ceiling + app default + explicit collaborator."""

from __future__ import annotations

from pathlib import Path

import pytest

from octop.config import OctopConfig
from octop.infra.apps.access import Action
from octop.infra.apps.service import AppService
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.principals import principal_from_user_row
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import WorkspaceService


class _NoWorkspaceSource:
    def workspace_for_agent(self, agent_id: str) -> None:
        return None


@pytest.fixture
def world(tmp_path: Path) -> dict[str, object]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    users = services.user_repo
    owner_id = users.create(username="owner", password_hash="h", role="user")
    admin_id = users.create(username="admin", password_hash="h", role="user")
    member_id = users.create(username="member", password_hash="h", role="user")
    viewer_id = users.create(username="viewer", password_hash="h", role="user")
    outsider_id = users.create(username="outsider", password_hash="h", role="user")
    workspaces = WorkspaceService(services)
    team = workspaces.create_team(owner_id, "Team")
    members = WorkspaceMemberService(workspaces)
    for user_id, role in (
        (admin_id, "admin"),
        (member_id, "member"),
        (viewer_id, "viewer"),
    ):
        members.add_member(
            team.workspace_id, actor_user_id=owner_id, target_user_id=user_id, role=role
        )
    services.agent_repo.create(
        agent_id="agent-a",
        user_id=owner_id,
        name="Agent A",
        workspace_id=team.workspace_id,
        workspace_shared=True,
    )
    app = services.light_app_repo.create(
        app_id="app_aaaaaaaaaa",
        agent_id="agent-a",
        owner_user_id=owner_id,
        name="App A",
        workspace_id=team.workspace_id,
        workspace_default_role="view",
    )
    service = AppService(
        app_repo=services.light_app_repo,
        agent_repo=services.agent_repo,
        user_repo=services.user_repo,
        workspaces=_NoWorkspaceSource(),  # type: ignore[arg-type]
        workspace_repo=services.workspace_repo,
        audit_repo=services.audit_repo,
        access_repo=services.app_access_repo,
    )
    return {
        "services": services,
        "service": service,
        "team": team,
        "app": app,
        "owner_id": owner_id,
        "admin_id": admin_id,
        "member_id": member_id,
        "viewer_id": viewer_id,
        "outsider_id": outsider_id,
    }


def test_member_gets_app_default_capped_by_workspace_role(world) -> None:
    service = world["service"]
    row = world["app"]
    services = world["services"]
    assert service.permission_for(row, world["member_id"], is_admin=False) == "view"
    assert service.access_role(row, world["member_id"], is_admin=False) == "view"

    services.light_app_repo.set_workspace_default_role(row.app_id, "edit_data")
    row = service.get(row.app_id)
    assert service.permission_for(row, world["member_id"], is_admin=False) == "edit_data"
    # Explicit collaborators can be promoted only up to the member ceiling.
    services.light_app_repo.set_collaborators(row.app_id, [(world["member_id"], "edit_structure")])
    assert service.permission_for(row, world["member_id"], is_admin=False) == "edit_data"


def test_viewer_stays_read_only(world) -> None:
    service = world["service"]
    services = world["services"]
    row = world["app"]
    services.light_app_repo.set_collaborators(row.app_id, [(world["viewer_id"], "edit_data")])
    assert service.permission_for(row, world["viewer_id"], is_admin=False) == "view"
    assert service.access_role(row, world["viewer_id"], is_admin=False) == "view"


def test_workspace_manager_manages_all_apps_without_being_app_owner(world) -> None:
    service = world["service"]
    row = world["app"]
    for user_id in (world["owner_id"], world["admin_id"]):
        assert service.permission_for(row, user_id, is_admin=False) == "edit_structure"
        assert service.access_role(row, user_id, is_admin=False) == "owner"
    services = world["services"]
    user_row = services.user_repo.get(world["admin_id"])
    assert user_row is not None
    decision = service.authorize(principal_from_user_row(user_row), row, Action.MANAGE_APP_SETTINGS)
    assert decision.allowed


def test_creator_exception_for_member_and_viewer(world) -> None:
    service = world["service"]
    services = world["services"]
    member_app = services.light_app_repo.create(
        app_id="app_member0001",
        agent_id="agent-a",
        owner_user_id=world["member_id"],
        name="Member App",
        workspace_id=world["team"].workspace_id,
    )
    assert (
        service.permission_for(member_app, world["member_id"], is_admin=False) == "edit_structure"
    )
    assert service.access_role(member_app, world["member_id"], is_admin=False) == "owner"

    viewer_app = services.light_app_repo.create(
        app_id="app_viewer0001",
        agent_id="agent-a",
        owner_user_id=world["viewer_id"],
        name="Viewer App",
        workspace_id=world["team"].workspace_id,
    )
    assert service.permission_for(viewer_app, world["viewer_id"], is_admin=False) == "view"
    user_row = services.user_repo.get(world["viewer_id"])
    assert user_row is not None
    assert not service.authorize(
        principal_from_user_row(user_row), viewer_app, Action.MANAGE_STRUCTURE
    ).allowed


def test_outsider_keeps_existing_app_acl_only(world) -> None:
    service = world["service"]
    row = world["app"]
    assert service.permission_for(row, world["outsider_id"], is_admin=False) is None
    services = world["services"]
    services.light_app_repo.set_collaborators(row.app_id, [(world["outsider_id"], "view")])
    assert service.permission_for(row, world["outsider_id"], is_admin=False) == "view"
    assert service.permission_for(row, world["outsider_id"], is_admin=False) != "edit_structure"


def test_archived_workspace_blocks_app_writes(world) -> None:
    service = world["service"]
    services = world["services"]
    row = world["app"]
    user_row = services.user_repo.get(world["member_id"])
    assert user_row is not None
    principal = principal_from_user_row(user_row)

    services.workspace_repo.update(world["team"].workspace_id, status="archived")
    row = service.get(row.app_id)
    assert service.authorize(principal, row, Action.VIEW_APP).allowed
    with pytest.raises(OctopError) as exc:
        service.authorize(principal, row, Action.CREATE_ROW)
    assert exc.value.code is ErrorCode.WORKSPACE_ARCHIVED


def test_list_for_user_includes_team_apps(world) -> None:
    service = world["service"]
    app_ids = {
        row.app_id
        for row, permission in service.list_for_user(world["member_id"], is_admin=False)
        if permission
    }
    assert world["app"].app_id in app_ids
