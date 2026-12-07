"""Agent capability resolution and workspace path classification."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.access import (
    AgentCapability,
    WorkspacePathKind,
    classify_workspace_path,
    path_capability,
    resolve_agent_access,
)


def _row(*, user_id: int | None = 1, is_shared: bool = False, workspace_shared: bool = False):
    return SimpleNamespace(
        user_id=user_id,
        is_shared=int(is_shared),
        workspace_shared=int(workspace_shared),
        workspace_id="ws_team",
    )


def test_creator_and_platform_admin_get_everything() -> None:
    creator = resolve_agent_access(_row(user_id=7), user_id=7)
    assert creator.capabilities == frozenset(AgentCapability)
    admin = resolve_agent_access(_row(user_id=7), user_id=99, is_platform_admin=True)
    assert admin.capabilities == frozenset(AgentCapability)


def test_workspace_manager_manages_but_cannot_read_system_or_user_memory() -> None:
    for role in ("owner", "admin"):
        access = resolve_agent_access(_row(user_id=7), user_id=99, workspace_role=role)
        assert access.can_manage
        assert access.allows(AgentCapability.WRITE_CONTENT)
        assert not access.allows(AgentCapability.WRITE_ROLE_FILES)
        assert not access.allows(AgentCapability.READ_SYSTEM)
        assert not access.allows(AgentCapability.READ_USER_MEMORY)
        assert not access.allows(AgentCapability.TERMINAL)


def test_member_and_viewer_only_use_shared_agents() -> None:
    private = _row(user_id=7, workspace_shared=False)
    member = resolve_agent_access(private, user_id=99, workspace_role="member")
    viewer = resolve_agent_access(private, user_id=99, workspace_role="viewer")
    assert member.capabilities == frozenset()
    assert viewer.capabilities == frozenset()

    shared = _row(user_id=7, workspace_shared=True)
    member = resolve_agent_access(shared, user_id=99, workspace_role="member")
    viewer = resolve_agent_access(shared, user_id=99, workspace_role="viewer")
    assert member.can_use
    assert member.allows(AgentCapability.WRITE_CONTENT)
    assert not member.can_manage
    assert viewer.allows(AgentCapability.READ_CONTENT)
    assert not viewer.can_use
    assert not viewer.allows(AgentCapability.WRITE_CONTENT)


def test_group_limited_platform_share_can_be_narrowed_by_caller() -> None:
    row = _row(user_id=7, is_shared=True)
    access = resolve_agent_access(
        row,
        user_id=99,
        workspace_role=None,
        platform_shared_visible=False,
    )
    assert access.capabilities == frozenset()
    visible = resolve_agent_access(row, user_id=99, platform_shared_visible=True)
    assert visible.can_use


def test_classify_workspace_paths() -> None:
    assert classify_workspace_path("SOUL.md") is WorkspacePathKind.ROLE
    assert classify_workspace_path("skills/demo/SKILL.md") is WorkspacePathKind.ROLE
    assert classify_workspace_path("MEMORY.md") is WorkspacePathKind.USER_MEMORY
    assert classify_workspace_path("USER.md") is WorkspacePathKind.USER_MEMORY
    assert classify_workspace_path(".octop/auth/token.json") is WorkspacePathKind.SYSTEM
    assert classify_workspace_path("memory.sqlite") is WorkspacePathKind.SYSTEM
    assert classify_workspace_path("outbound/report.md") is WorkspacePathKind.CONTENT
    assert classify_workspace_path("/logo.png") is WorkspacePathKind.CONTENT
    assert classify_workspace_path(".") is WorkspacePathKind.CONTENT


def test_classify_workspace_paths_rejects_dot_segments() -> None:
    for path in (
        "x/../MEMORY.md",
        "docs/../../SOUL.md",
        "../.octop/auth/token.json",
        "skills/../MEMORY.md",
    ):
        with pytest.raises(OctopError) as exc_info:
            classify_workspace_path(path)
        assert exc_info.value.code is ErrorCode.FORBIDDEN


def test_path_capability_mapping() -> None:
    assert path_capability(WorkspacePathKind.CONTENT, write=False) is AgentCapability.READ_CONTENT
    assert path_capability(WorkspacePathKind.CONTENT, write=True) is AgentCapability.WRITE_CONTENT
    assert path_capability(WorkspacePathKind.ROLE, write=True) is AgentCapability.WRITE_ROLE_FILES
    assert path_capability(WorkspacePathKind.SYSTEM, write=False) is AgentCapability.READ_SYSTEM
    assert (
        path_capability(WorkspacePathKind.USER_MEMORY, write=True)
        is AgentCapability.WRITE_USER_MEMORY
    )
