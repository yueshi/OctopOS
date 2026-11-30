"""Collaboration workspaces (P1 kernel).

See ``docs/shared-workspace-data-foundation-design.md`` §3–§4. This package
owns workspace lifecycle, membership rules, and (from P1-4) the single
authorization kernel. It must not import ``api/`` or ``cli/``.
"""

from octop.infra.workspaces.access import (
    AgentAccess,
    AgentCapability,
    WorkspacePathKind,
    classify_workspace_path,
    path_capability,
    resolve_agent_access,
)
from octop.infra.workspaces.files import WorkspaceFileService, normalize_shared_path
from octop.infra.workspaces.members import WorkspaceMemberService
from octop.infra.workspaces.service import (
    MAX_WORKSPACE_NAME_LENGTH,
    TEAM_WORKSPACE_LIMIT,
    WorkspaceService,
    validate_workspace_name,
    validate_workspace_role,
)

__all__ = [
    "MAX_WORKSPACE_NAME_LENGTH",
    "TEAM_WORKSPACE_LIMIT",
    "AgentAccess",
    "AgentCapability",
    "WorkspaceFileService",
    "WorkspaceMemberService",
    "WorkspacePathKind",
    "WorkspaceService",
    "classify_workspace_path",
    "normalize_shared_path",
    "path_capability",
    "resolve_agent_access",
    "validate_workspace_name",
    "validate_workspace_role",
]
