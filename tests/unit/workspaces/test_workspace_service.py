"""Workspace lifecycle and membership behavior (P1-2)."""

from __future__ import annotations

from pathlib import Path

import pytest

from octop.config import OctopConfig
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import SharedServices, build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import (
    TEAM_WORKSPACE_LIMIT,
    WorkspaceService,
)


@pytest.fixture
def services(tmp_path: Path) -> SharedServices:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    return build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())


def _member(services: SharedServices, name: str) -> int:
    return services.user_repo.create(username=name, password_hash="h", role="user", kind="member")


def _team(services: SharedServices, owner_id: int, name: str = "Team"):
    return WorkspaceService(services).create_team(owner_id, name)


def test_personal_workspace_is_idempotent(services: SharedServices) -> None:
    uid = _member(services, "alice")
    workspace = WorkspaceService(services)
    first = workspace.ensure_personal_workspace(uid)
    second = workspace.ensure_personal_workspace(uid)
    assert first is not None and second is not None
    assert first.workspace_id == second.workspace_id == f"ws_u{uid}"
    assert first.kind == "personal"
    members = workspace.repo.list_members(first.workspace_id)
    assert [(m.user_id, m.role) for m in members] == [(uid, "owner")]


def test_guest_has_no_personal_workspace(services: SharedServices) -> None:
    guest = services.user_repo.create(
        username="guest", password_hash="h", role="user", kind="guest"
    )
    assert WorkspaceService(services).ensure_personal_workspace(guest) is None


def test_create_team_adds_creator_as_owner_and_lists_it(
    services: SharedServices,
) -> None:
    alice = _member(services, "alice")
    bob = _member(services, "bob")
    workspace = _team(services, alice, "  Sales   Team  ")
    assert workspace.name == "Sales Team"
    assert workspace.kind == "team"
    assert workspace.created_by_user_id == alice

    svc = WorkspaceService(services)
    members = svc.repo.list_members(workspace.workspace_id)
    assert [(m.user_id, m.role) for m in members] == [(alice, "owner")]
    assert [w.workspace_id for w, _ in svc.list_visible(alice)] == [
        f"ws_u{alice}",
        workspace.workspace_id,
    ]
    assert [w.workspace_id for w, _ in svc.list_visible(bob)] == [f"ws_u{bob}"]
    admin_default = {
        w.workspace_id: role for w, role in svc.list_visible(alice, platform_admin=True)
    }
    assert admin_default == {
        f"ws_u{alice}": "owner",
        workspace.workspace_id: None,
    }
    admin_all = {
        w.workspace_id for w, _ in svc.list_visible(alice, platform_admin=True, all_personal=True)
    }
    assert admin_all == {f"ws_u{alice}", f"ws_u{bob}", workspace.workspace_id}


def test_team_workspace_limit(services: SharedServices) -> None:
    alice = _member(services, "alice")
    svc = WorkspaceService(services)
    for index in range(TEAM_WORKSPACE_LIMIT):
        svc.create_team(alice, f"Team {index}")
    with pytest.raises(OctopError) as exc:
        svc.create_team(alice, "One too many")
    assert exc.value.code is ErrorCode.WORKSPACE_LIMIT_EXCEEDED


def test_personal_space_cannot_be_renamed_or_archived(
    services: SharedServices,
) -> None:
    alice = _member(services, "alice")
    svc = WorkspaceService(services)
    personal = svc.ensure_personal_workspace(alice)
    assert personal is not None
    for action in (
        lambda: svc.rename(personal.workspace_id, actor_user_id=alice, name="Me"),
        lambda: svc.archive(personal.workspace_id, actor_user_id=alice),
    ):
        with pytest.raises(OctopError) as exc:
            action()
        assert exc.value.code is ErrorCode.WORKSPACE_PERSONAL_IMMUTABLE


def test_archive_blocks_content_writes_until_restored(
    services: SharedServices,
) -> None:
    alice = _member(services, "alice")
    svc = WorkspaceService(services)
    team = svc.create_team(alice, "Team")
    svc.archive(team.workspace_id, actor_user_id=alice)
    with pytest.raises(OctopError) as exc:
        svc.assert_writable(team.workspace_id)
    assert exc.value.code is ErrorCode.WORKSPACE_ARCHIVED
    svc.restore(team.workspace_id, actor_user_id=alice)
    assert svc.assert_writable(team.workspace_id).status == "active"


def test_resolve_agent_creation_workspace_permissions(
    services: SharedServices,
) -> None:
    owner = _member(services, "agent_owner")
    member = _member(services, "agent_member")
    viewer = _member(services, "agent_viewer")
    outsider = _member(services, "agent_outsider")
    svc = WorkspaceService(services)
    members = WorkspaceMemberService(svc)
    team = svc.create_team(owner, "Agents")
    members.add_member(team.workspace_id, actor_user_id=owner, target_user_id=member, role="member")
    members.add_member(team.workspace_id, actor_user_id=owner, target_user_id=viewer, role="viewer")

    assert svc.resolve_agent_creation_workspace(owner, None) == f"ws_u{owner}"
    for actor in (owner, member):
        assert svc.resolve_agent_creation_workspace(actor, team.workspace_id) == team.workspace_id
    for actor in (viewer, outsider):
        with pytest.raises(OctopError) as exc:
            svc.resolve_agent_creation_workspace(actor, team.workspace_id)
        assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN

    svc.ensure_personal_workspace(outsider)
    other_personal = svc.personal_workspace_id(outsider)
    with pytest.raises(OctopError) as exc:
        svc.resolve_agent_creation_workspace(owner, other_personal)
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN

    with pytest.raises(OctopError) as exc:
        svc.resolve_agent_creation_workspace(owner, team.workspace_id, is_shared=True)
    assert exc.value.code is ErrorCode.TEAM_NOT_SHAREABLE

    svc.archive(team.workspace_id, actor_user_id=owner)
    with pytest.raises(OctopError) as exc:
        svc.resolve_agent_creation_workspace(owner, team.workspace_id)
    assert exc.value.code is ErrorCode.WORKSPACE_ARCHIVED


def test_member_add_permissions_and_duplicates(services: SharedServices) -> None:
    owner_id = _member(services, "owner")
    admin_id = _member(services, "admin")
    member_id = _member(services, "member")
    guest_id = services.user_repo.create(
        username="guest", password_hash="h", role="user", kind="guest"
    )
    team = _team(services, owner_id)
    members = WorkspaceMemberService(WorkspaceService(services))

    members.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=admin_id, role="admin"
    )
    with pytest.raises(OctopError) as exc:
        members.add_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=guest_id,
            role="member",
        )
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN
    with pytest.raises(OctopError) as exc:
        members.add_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=member_id,
            role="owner",
        )
    assert exc.value.code is ErrorCode.WORKSPACE_ROLE_INVALID
    with pytest.raises(OctopError) as exc:
        members.add_member(
            team.workspace_id,
            actor_user_id=admin_id,
            target_user_id=member_id,
            role="admin",
        )
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN

    members.add_member(
        team.workspace_id, actor_user_id=admin_id, target_user_id=member_id, role="member"
    )
    with pytest.raises(OctopError) as exc:
        members.add_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=member_id,
            role="viewer",
        )
    assert exc.value.code is ErrorCode.WORKSPACE_MEMBER_EXISTS


def test_last_owner_cannot_be_demoted_or_removed(
    services: SharedServices,
) -> None:
    owner_id = _member(services, "owner")
    second_id = _member(services, "second")
    team = _team(services, owner_id)
    svc = WorkspaceService(services)
    members = WorkspaceMemberService(svc)
    members.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=second_id, role="member"
    )

    with pytest.raises(OctopError) as exc:
        members.update_role(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=owner_id,
            role="member",
        )
    assert exc.value.code is ErrorCode.WORKSPACE_LAST_OWNER
    with pytest.raises(OctopError) as exc:
        members.remove_member(team.workspace_id, actor_user_id=owner_id, target_user_id=owner_id)
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN

    # Two-step transfer: promote the second member, then demote the first.
    members.update_role(
        team.workspace_id,
        actor_user_id=owner_id,
        target_user_id=second_id,
        role="owner",
    )
    members.update_role(
        team.workspace_id,
        actor_user_id=owner_id,
        target_user_id=owner_id,
        role="member",
    )
    with pytest.raises(OctopError) as exc:
        svc.assert_user_removable(second_id)
    assert exc.value.code is ErrorCode.WORKSPACE_LAST_OWNER


def test_removing_member_requires_transfer_and_disables_bound_jobs(
    services: SharedServices,
) -> None:
    owner_id = _member(services, "owner")
    leaver_id = _member(services, "leaver")
    recipient_id = _member(services, "recipient")
    team = _team(services, owner_id)
    svc = WorkspaceService(services)
    members = WorkspaceMemberService(svc)
    for user_id, role in ((leaver_id, "member"), (recipient_id, "member")):
        members.add_member(
            team.workspace_id, actor_user_id=owner_id, target_user_id=user_id, role=role
        )

    services.agent_repo.create(
        agent_id="agent-a",
        user_id=leaver_id,
        name="Agent A",
        mcp_servers='["notion"]',
        workspace_id=team.workspace_id,
    )
    services.light_app_repo.create(
        app_id="app-a",
        agent_id="agent-a",
        owner_user_id=leaver_id,
        name="App A",
        workspace_id=team.workspace_id,
    )
    services.light_app_repo.append_data_row("app-a", "main", {"name": "row"}, created_by=leaver_id)
    with services.db.transaction() as conn:
        conn.execute(
            "INSERT INTO cron_jobs(cron_id, agent_id, user_id, schedule_spec, prompt, "
            "session_key, enabled, created_at, updated_at) "
            "VALUES ('cron-a', 'agent-a', ?, '0 9 * * *', 'p', 's', 1, 1, 1)",
            (leaver_id,),
        )
        conn.execute(
            "INSERT INTO channels(channel_id, agent_id, user_id, kind, name, config_json, "
            "enabled, created_at, updated_at) "
            "VALUES ('ch-a', 'agent-a', ?, 'telegram', 'ch', '{}', 1, 1, 1)",
            (leaver_id,),
        )

    with pytest.raises(OctopError) as exc:
        members.remove_member(team.workspace_id, actor_user_id=owner_id, target_user_id=leaver_id)
    assert exc.value.code is ErrorCode.WORKSPACE_MEMBER_HAS_RESOURCES
    with pytest.raises(OctopError) as exc:
        members.remove_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=leaver_id,
            transfer_to=recipient_id,
            running_agent_ids={"agent-a"},
        )
    assert exc.value.code is ErrorCode.WORKSPACE_AGENT_RUNNING

    members.remove_member(
        team.workspace_id,
        actor_user_id=owner_id,
        target_user_id=leaver_id,
        transfer_to=recipient_id,
    )
    transferred = services.agent_repo.get("agent-a")
    assert transferred.user_id == recipient_id
    # User-scoped connector credentials must not silently move to the recipient.
    assert transferred.mcp_servers is None
    assert services.light_app_repo.get("app-a").owner_user_id == recipient_id
    with services.db.connect() as conn:
        row = conn.execute(
            "SELECT row_owner_user_id FROM light_app_rows WHERE app_id = 'app-a'"
        ).fetchone()
        cron = conn.execute("SELECT enabled FROM cron_jobs WHERE cron_id = 'cron-a'").fetchone()
        channel = conn.execute("SELECT enabled FROM channels WHERE channel_id = 'ch-a'").fetchone()
    assert row["row_owner_user_id"] == recipient_id
    assert cron["enabled"] == 0
    assert channel["enabled"] == 0
    assert members._repo.get_member(team.workspace_id, leaver_id).status == "removed"


def test_removing_member_rejects_agent_name_conflicts(
    services: SharedServices,
) -> None:
    owner_id = _member(services, "owner")
    leaver_id = _member(services, "leaver")
    recipient_id = _member(services, "recipient")
    team = _team(services, owner_id)
    members = WorkspaceMemberService(WorkspaceService(services))
    for user_id in (leaver_id, recipient_id):
        members.add_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=user_id,
            role="member",
        )
    services.agent_repo.create(
        agent_id="agent-a",
        user_id=leaver_id,
        name="Same Name",
        workspace_id=team.workspace_id,
    )
    services.agent_repo.create(agent_id="agent-b", user_id=recipient_id, name="Same Name")
    with pytest.raises(OctopError) as exc:
        members.remove_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=leaver_id,
            transfer_to=recipient_id,
        )
    assert exc.value.code is ErrorCode.WORKSPACE_RESOURCE_CONFLICT


def test_admin_cannot_manage_owners_or_other_admins(services: SharedServices) -> None:
    owner_id = _member(services, "owner")
    admin_id = _member(services, "admin")
    other_admin_id = _member(services, "other-admin")
    team = _team(services, owner_id)
    members = WorkspaceMemberService(WorkspaceService(services))
    for user_id in (admin_id, other_admin_id):
        members.add_member(
            team.workspace_id,
            actor_user_id=owner_id,
            target_user_id=user_id,
            role="admin",
        )
    with pytest.raises(OctopError) as exc:
        members.remove_member(
            team.workspace_id, actor_user_id=admin_id, target_user_id=other_admin_id
        )
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN
    with pytest.raises(OctopError) as exc:
        members.update_role(
            team.workspace_id,
            actor_user_id=admin_id,
            target_user_id=owner_id,
            role="member",
        )
    assert exc.value.code is ErrorCode.WORKSPACE_FORBIDDEN
