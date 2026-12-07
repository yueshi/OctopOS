"""Single authorization kernel for agent access inside a workspace.

Two orthogonal audience layers (design §3.3):

* Platform layer: ``agents.is_shared`` (+ user-group grants once the upstream
  merge lands). Workspace membership never widens it.
* Workspace layer: ``agents.workspace_shared`` plus the caller's role in the
  agent's workspace.

The resolver returns a capability set; routers call ``require_agent_capability``
instead of scattering ``if role == ...`` checks.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from octop.infra.db.repos.workspaces import (
    WORKSPACE_ROLE_ADMIN,
    WORKSPACE_ROLE_MEMBER,
    WORKSPACE_ROLE_OWNER,
    WORKSPACE_ROLE_VIEWER,
)
from octop.infra.errors import ErrorCode, OctopError


class AgentCapability(StrEnum):
    USE = "use"
    READ_CONTENT = "read_content"
    WRITE_CONTENT = "write_content"
    WRITE_ROLE_FILES = "write_role_files"
    READ_SYSTEM = "read_system"
    WRITE_SYSTEM = "write_system"
    READ_USER_MEMORY = "read_user_memory"
    WRITE_USER_MEMORY = "write_user_memory"
    TERMINAL = "terminal"
    MANAGE = "manage"


class WorkspacePathKind(StrEnum):
    CONTENT = "content"
    ROLE = "role"
    SYSTEM = "system"
    USER_MEMORY = "user_memory"


_ALL_CAPABILITIES = frozenset(AgentCapability)
# Workspace owner/admin manage agents and their ordinary content, but system
# files, USER/MEMORY.md and terminal stay with the creator and platform admins
# (design §12.3 C9).
_WORKSPACE_MANAGER_CAPABILITIES = frozenset(
    {
        AgentCapability.USE,
        AgentCapability.READ_CONTENT,
        AgentCapability.WRITE_CONTENT,
        AgentCapability.MANAGE,
    }
)
_MEMBER_CAPABILITIES = frozenset(
    {
        AgentCapability.USE,
        AgentCapability.READ_CONTENT,
        AgentCapability.WRITE_CONTENT,
    }
)
_VIEWER_CAPABILITIES = frozenset({AgentCapability.READ_CONTENT})
_PLATFORM_SHARED_CAPABILITIES = frozenset({AgentCapability.USE, AgentCapability.READ_CONTENT})


def _flag(row: Any, name: str) -> bool:
    return int(getattr(row, name, 0) or 0) == 1


def agent_is_platform_shared(row: Any) -> bool:
    return _flag(row, "is_shared")


def agent_is_workspace_shared(row: Any) -> bool:
    return _flag(row, "workspace_shared")


@dataclass(frozen=True)
class AgentAccess:
    capabilities: frozenset[AgentCapability]
    workspace_role: str | None
    is_creator: bool
    is_platform_admin: bool

    def allows(self, capability: AgentCapability) -> bool:
        return capability in self.capabilities

    @property
    def can_use(self) -> bool:
        return AgentCapability.USE in self.capabilities

    @property
    def can_manage(self) -> bool:
        return AgentCapability.MANAGE in self.capabilities

    @property
    def can_read(self) -> bool:
        return AgentCapability.READ_CONTENT in self.capabilities


def resolve_agent_access(
    row: Any,
    *,
    user_id: int,
    is_platform_admin: bool = False,
    workspace_role: str | None = None,
    platform_shared_visible: bool | None = None,
) -> AgentAccess:
    """Resolve capabilities for *user_id* on *row*.

    ``platform_shared_visible`` is the platform-layer audience decision (today
    ``is_shared``; after the upstream merge it also checks user-group grants).
    Callers that already know the answer pass it explicitly, so a group-limited
    expert is never widened by workspace membership.
    """
    creator = row.user_id is not None and int(row.user_id) == user_id
    if is_platform_admin or creator:
        return AgentAccess(
            capabilities=_ALL_CAPABILITIES,
            workspace_role=workspace_role,
            is_creator=creator,
            is_platform_admin=is_platform_admin,
        )

    shared_visible = (
        agent_is_platform_shared(row)
        if platform_shared_visible is None
        else platform_shared_visible
    )
    if workspace_role in (WORKSPACE_ROLE_OWNER, WORKSPACE_ROLE_ADMIN):
        capabilities = _WORKSPACE_MANAGER_CAPABILITIES
    elif workspace_role == WORKSPACE_ROLE_MEMBER:
        capabilities = (
            _MEMBER_CAPABILITIES
            if agent_is_workspace_shared(row) or shared_visible
            else frozenset()
        )
    elif workspace_role == WORKSPACE_ROLE_VIEWER:
        capabilities = (
            _VIEWER_CAPABILITIES
            if agent_is_workspace_shared(row) or shared_visible
            else frozenset()
        )
    else:
        # No workspace (legacy/system agents) or the caller is not a member.
        capabilities = _PLATFORM_SHARED_CAPABILITIES if shared_visible else frozenset()
    return AgentAccess(
        capabilities=capabilities,
        workspace_role=workspace_role,
        is_creator=False,
        is_platform_admin=False,
    )


_SYSTEM_TOP_LEVEL = frozenset({".octop", ".octop-auth"})
_ROLE_TOP_LEVEL = frozenset({"skills"})
_USER_MEMORY_FILES = frozenset({"MEMORY.md", "USER.md"})
_SYSTEM_FILES = frozenset({"memory.sqlite", "memory.sqlite-wal", "memory.sqlite-shm"})


def classify_workspace_path(path: str | None) -> WorkspacePathKind:
    """Classify an agent-private workspace path for file authorization.

    Does not resolve host-absolute paths; callers pass the workspace-relative
    figure they are about to read/write. Anything unrecognized is ordinary
    content and still requires agent access.

    Dot segments are rejected: the harness backend resolves ``x/../MEMORY.md``
    to ``MEMORY.md``, so classifying the raw string would let protected files
    look like ordinary content.
    """
    raw = (path or "").replace("\\", "/").strip()
    while raw.startswith("./"):
        raw = raw[2:]
    rel = raw.lstrip("/")
    parts = [part for part in rel.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "workspace path must not contain '..'",
        )
    if not parts:
        return WorkspacePathKind.CONTENT
    if len(parts) == 1 and parts[0] in _USER_MEMORY_FILES:
        return WorkspacePathKind.USER_MEMORY
    if len(parts) == 1 and parts[0] in _SYSTEM_FILES:
        return WorkspacePathKind.SYSTEM
    if parts[0] in _SYSTEM_TOP_LEVEL:
        return WorkspacePathKind.SYSTEM
    if parts[0] in _ROLE_TOP_LEVEL or rel == "SOUL.md":
        return WorkspacePathKind.ROLE
    return WorkspacePathKind.CONTENT


def path_capability(kind: WorkspacePathKind, *, write: bool) -> AgentCapability:
    if kind is WorkspacePathKind.SYSTEM:
        return AgentCapability.WRITE_SYSTEM if write else AgentCapability.READ_SYSTEM
    if kind is WorkspacePathKind.USER_MEMORY:
        return AgentCapability.WRITE_USER_MEMORY if write else AgentCapability.READ_USER_MEMORY
    if kind is WorkspacePathKind.ROLE:
        return AgentCapability.WRITE_ROLE_FILES if write else AgentCapability.READ_CONTENT
    return AgentCapability.WRITE_CONTENT if write else AgentCapability.READ_CONTENT
