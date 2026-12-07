"""Agent tools for shared-workspace files (P2-4).

The tools operate on the agent's home team workspace only. The actor is
resolved from the turn context, never from the agent owner:

- dashboard / CLI / API / MCP turns use ``configurable.user``;
- IM turns must be a private chat from a verified sender (or an explicit
  scheduled owner run), and the sender becomes the actor;
- every call re-checks active membership, so a shared team agent exposes
  nothing to people who are not members of that workspace.

Reads are capped at 256 KB of UTF-8 text. Writes and deletes require the
``version`` token (the same ``If-Match`` semantics as the HTTP API).
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Annotated, Any

from langchain_core.tools import StructuredTool
from pydantic import Field

from octop.infra.errors import OctopError
from octop.infra.workspaces.files import WorkspaceFileService
from octop.infra.workspaces.service import WorkspaceService
from octop.infra.workspaces.tool_identity import (
    active_actor,
    resolve_tool_actor,
    team_workspace,
)

if TYPE_CHECKING:
    from octop.infra.db.services import SharedServices

WORKSPACE_FILE_TOOL_NAMES: tuple[str, ...] = (
    "workspace_files_list",
    "workspace_files_read",
    "workspace_files_write",
    "workspace_files_delete",
)

MAX_TOOL_READ_BYTES = 256 * 1024


def _ok(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _error(message: str) -> str:
    return _ok({"error": message})


def build_workspace_file_tools(
    *,
    services: SharedServices,
    workspace_id: str | None,
) -> list[StructuredTool]:
    """Return ``workspace_files_*`` tools bound to the agent's team workspace."""

    def _service_for_call(*, write: bool) -> tuple[WorkspaceFileService, int]:
        actor = active_actor(services, resolve_tool_actor())
        workspace = team_workspace(services, workspace_id)
        service = WorkspaceService(services)
        if write:
            member = service.require_role(workspace.workspace_id, actor, "member")
            service.assert_writable(workspace)
        else:
            member = service.require_member(workspace.workspace_id, actor)
        return (
            WorkspaceFileService(
                services,
                workspace,
                actor_role=member.role if member is not None else None,
            ),
            actor,
        )

    async def workspace_files_list(
        path: Annotated[
            str,
            Field(description="Directory relative to the shared root; '.' for the root."),
        ] = ".",
    ) -> str:
        try:
            files, _actor = _service_for_call(write=False)
            entries = await files.list(path)
            return _ok(
                {
                    "workspace_id": files.workspace.workspace_id,
                    "path": path,
                    "entries": entries,
                }
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def workspace_files_read(
        path: Annotated[str, Field(description="File path relative to the shared root.")],
    ) -> str:
        try:
            files, _actor = _service_for_call(write=False)
            content = await files.read_text(path, max_bytes=MAX_TOOL_READ_BYTES)
            row = files.index_row(path)
            return _ok(
                {
                    "path": path,
                    "version": row.version if row is not None else 1,
                    "content": content,
                }
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def workspace_files_write(
        path: Annotated[str, Field(description="File path relative to the shared root.")],
        content: Annotated[str, Field(description="Full UTF-8 text to write.")],
        expected_version: Annotated[
            int | None,
            Field(
                description=(
                    "Current version when overwriting an existing file. Omit only when "
                    "creating a new file; a blind overwrite is rejected."
                ),
            ),
        ] = None,
    ) -> str:
        try:
            files, actor = _service_for_call(write=True)
            row = await files.write(
                path,
                content.encode("utf-8"),
                expected_version=expected_version,
                actor_user_id=actor,
            )
            return _ok(
                {
                    "path": row.path,
                    "version": row.version,
                    "size": row.size,
                    "sha256": row.sha256,
                }
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def workspace_files_delete(
        path: Annotated[
            str, Field(description="File or directory path relative to the shared root.")
        ],
        expected_version: Annotated[
            int,
            Field(description="Current version from list/read; deletes never overwrite blindly."),
        ],
    ) -> str:
        try:
            files, actor = _service_for_call(write=True)
            await files.delete(path, expected_version=expected_version, actor_user_id=actor)
            return _ok({"path": path, "deleted": True})
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    return [
        StructuredTool.from_function(
            coroutine=workspace_files_list,
            name="workspace_files_list",
            description=(
                "List shared files in this agent's team workspace. Paths are relative to "
                "the shared root; use '.' for the root."
            ),
        ),
        StructuredTool.from_function(
            coroutine=workspace_files_read,
            name="workspace_files_read",
            description=(
                "Read a UTF-8 text file from the team workspace's shared root (at most "
                "256 KB). Use workspace_files_list first to discover paths and versions."
            ),
        ),
        StructuredTool.from_function(
            coroutine=workspace_files_write,
            name="workspace_files_write",
            description=(
                "Create or overwrite a text file in the shared root. Pass the current "
                "version to overwrite; omit it only for a new file."
            ),
        ),
        StructuredTool.from_function(
            coroutine=workspace_files_delete,
            name="workspace_files_delete",
            description=(
                "Delete a file or directory subtree from the shared root. Requires the "
                "current version."
            ),
        ),
    ]


__all__ = [
    "MAX_TOOL_READ_BYTES",
    "WORKSPACE_FILE_TOOL_NAMES",
    "build_workspace_file_tools",
]
