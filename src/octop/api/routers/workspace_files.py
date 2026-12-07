"""Shared workspace files: list, read, write, delete, move, rebuild index, history.

Paths are normalized POSIX paths relative to ``shared/``. Overwrite, delete and
move require ``If-Match: "<workspace_files.version>"``; missing prerequisites
return 428 and a stale version returns 409.
"""

from __future__ import annotations

import mimetypes
from typing import Any, Literal, cast

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.db.repos.workspaces import WORKSPACE_ROLE_ADMIN
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.workspaces.files import MAX_SHARED_FILE_BYTES, WorkspaceFileService
from octop.infra.workspaces.service import WorkspaceService

router = APIRouter()


class WorkspaceFileOut(BaseModel):
    path: str = Field(description="Normalized path relative to the shared root.")
    name: str = Field(description="Basename.")
    kind: Literal["file", "dir"] = Field(description="File or directory.")
    size: int = Field(description="File size in bytes; 0 for directories.")
    version: int = Field(description="If-Match version token.")
    sha256: str = Field(default="", description="Content fingerprint, when indexed.")
    modified_at: str | None = Field(default=None, description="Backend modified time.")


class WorkspaceFileWriteOut(BaseModel):
    path: str
    version: int
    size: int
    sha256: str


class MoveWorkspaceFileBody(BaseModel):
    source: str = Field(description="Existing path relative to shared/.")
    destination: str = Field(description="New path relative to shared/.")


class RebuildIndexOut(BaseModel):
    indexed: int = Field(description="Rows created or refreshed.")
    removed: int = Field(description="Index rows marked deleted because the backend lost them.")


class WorkspaceFileVersionOut(BaseModel):
    path: str
    version: int
    size: int
    sha256: str
    actor_user_id: int | None = None
    created_at: int


class RestoreWorkspaceFileBody(BaseModel):
    path: str = Field(description="Path relative to the shared root.")
    version: int = Field(ge=1, description="Historical version to restore as a new version.")


class WorkspacePathAclOut(BaseModel):
    path: str = Field(description="Shared-root prefix the rule applies to; '.' is the root.")
    read_role: Literal["viewer", "member", "admin"]
    write_role: Literal["viewer", "member", "admin"]
    updated_at: int


class SetWorkspacePathAclBody(BaseModel):
    path: str = Field(description="Directory or file prefix relative to shared/; '.' for all.")
    read_role: Literal["viewer", "member", "admin"] = Field(
        default="viewer",
        description="Minimum workspace role allowed to list/read this subtree.",
    )
    write_role: Literal["viewer", "member", "admin"] = Field(
        default="member",
        description="Minimum workspace role allowed to write/delete/move this subtree.",
    )


def _if_match_version(if_match: str | None) -> int | None:
    if if_match is None or not if_match.strip():
        return None
    value = if_match.strip()
    if value.startswith("W/"):
        value = value[2:].strip()
    value = value.strip('"')
    try:
        version = int(value)
    except ValueError as exc:
        raise OctopError(
            ErrorCode.WORKSPACE_FILE_INVALID, "If-Match must be a workspace file version"
        ) from exc
    if version < 1:
        raise OctopError(
            ErrorCode.WORKSPACE_FILE_INVALID, "If-Match must be a workspace file version"
        )
    return version


def _file_service(
    server: Any, workspace_id: str, user: Any, *, write: bool
) -> WorkspaceFileService:
    service = WorkspaceService(server.services)
    member = service.require_member(workspace_id, user.id, platform_admin=user.is_admin)
    workspace = service.get(workspace_id)
    service.assert_team(workspace)
    if write:
        service.assert_writable(workspace)
        if member is not None and member.role == "viewer":
            raise OctopError(
                ErrorCode.WORKSPACE_FILE_FORBIDDEN,
                "viewers have read-only access to shared files",
            )
    return WorkspaceFileService(
        server.services,
        workspace,
        actor_role=member.role if member is not None else None,
        platform_admin=user.is_admin,
    )


def _admin_file_service(
    server: Any,
    workspace_id: str,
    user: Any,
    *,
    write: bool = False,
) -> WorkspaceFileService:
    service = WorkspaceService(server.services)
    member = service.require_role(
        workspace_id,
        user.id,
        WORKSPACE_ROLE_ADMIN,
        platform_admin=user.is_admin,
    )
    workspace = service.get(workspace_id)
    service.assert_team(workspace)
    if write:
        service.assert_writable(workspace)
    return WorkspaceFileService(
        server.services,
        workspace,
        actor_role=member.role if member is not None else None,
        platform_admin=user.is_admin,
    )


def _file_out(item: dict[str, object]) -> WorkspaceFileOut:
    return WorkspaceFileOut(
        path=str(item["path"]),
        name=str(item.get("name") or str(item["path"]).rsplit("/", 1)[-1]),
        kind="dir" if item.get("kind") == "dir" else "file",
        size=int(cast("int | str", item.get("size") or 0)),
        version=int(cast("int | str", item.get("version") or 1)),
        sha256=str(item.get("sha256") or ""),
        modified_at=(str(item["modified_at"]) if item.get("modified_at") is not None else None),
    )


@router.get(
    "/{workspace_id}/files",
    response_model=list[WorkspaceFileOut],
    summary="List shared files",
)
async def list_workspace_files(
    workspace_id: str,
    path: str = Query(default=".", description="Directory relative to shared/."),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[WorkspaceFileOut]:
    service = _file_service(server, workspace_id, user, write=False)
    return [_file_out(item) for item in await service.list(path)]


@router.post(
    "/{workspace_id}/files/rebuild-index",
    response_model=RebuildIndexOut,
    summary="Rebuild the shared-file index",
    description="Owner/admin only. Reads the shared root and repairs missing/stale index rows.",
)
async def rebuild_workspace_file_index(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> RebuildIndexOut:
    service = WorkspaceService(server.services)
    service.require_role(
        workspace_id,
        user.id,
        WORKSPACE_ROLE_ADMIN,
        platform_admin=user.is_admin,
    )
    workspace = service.get(workspace_id)
    service.assert_team(workspace)
    result = await WorkspaceFileService(server.services, workspace).rebuild_index(
        actor_user_id=user.id
    )
    return RebuildIndexOut(**result)


@router.post(
    "/{workspace_id}/files/move",
    response_model=WorkspaceFileWriteOut,
    summary="Move or rename a shared file",
)
async def move_workspace_file(
    workspace_id: str,
    body: MoveWorkspaceFileBody,
    if_match: str | None = Header(default=None, alias="If-Match"),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceFileWriteOut:
    service = _file_service(server, workspace_id, user, write=True)
    row = await service.move(
        body.source,
        body.destination,
        expected_version=_if_match_version(if_match),
        actor_user_id=user.id,
    )
    return WorkspaceFileWriteOut(
        path=row.path, version=row.version, size=row.size, sha256=row.sha256
    )


def _acl_out(row: Any) -> WorkspacePathAclOut:
    return WorkspacePathAclOut(
        path=row.path,
        read_role=row.read_role,
        write_role=row.write_role,
        updated_at=row.updated_at,
    )


@router.get(
    "/{workspace_id}/file-acl",
    response_model=list[WorkspacePathAclOut],
    summary="List shared path ACL rules",
    description=(
        "Owner/admin only. Rules use the most specific matching path prefix; "
        "the defaults are read=viewer and write=member."
    ),
)
async def list_workspace_path_acl(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[WorkspacePathAclOut]:
    service = _admin_file_service(server, workspace_id, user)
    return [_acl_out(row) for row in service.list_acl()]


@router.put(
    "/{workspace_id}/file-acl",
    response_model=WorkspacePathAclOut,
    summary="Set a shared path ACL rule",
    description=(
        "Owner/admin only. The rule applies to the path and everything under it; "
        "a deeper rule overrides the requirement for its own subtree."
    ),
)
async def set_workspace_path_acl(
    workspace_id: str,
    body: SetWorkspacePathAclBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspacePathAclOut:
    service = _admin_file_service(server, workspace_id, user, write=True)
    row = service.set_acl(
        body.path,
        read_role=body.read_role,
        write_role=body.write_role,
        actor_user_id=user.id,
    )
    return _acl_out(row)


@router.delete(
    "/{workspace_id}/file-acl",
    status_code=204,
    summary="Delete a shared path ACL rule",
    description="Owner/admin only. Removing a rule restores the workspace defaults.",
)
async def delete_workspace_path_acl(
    workspace_id: str,
    path: str = Query(description="Shared-root prefix whose rule should be removed."),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    service = _admin_file_service(server, workspace_id, user, write=True)
    service.delete_acl(path, actor_user_id=user.id)
    return Response(status_code=204)


@router.get(
    "/{workspace_id}/file-history",
    response_model=list[WorkspaceFileVersionOut],
    summary="List a shared file's version history",
    description="Owner/admin only. Returns archived versions newest first.",
)
async def workspace_file_history(
    workspace_id: str,
    path: str = Query(description="Path relative to the shared root."),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[WorkspaceFileVersionOut]:
    service = _admin_file_service(server, workspace_id, user)
    rows = service.history(path, limit=limit, offset=offset)
    return [
        WorkspaceFileVersionOut(
            path=row.path,
            version=row.version,
            size=row.size,
            sha256=row.sha256,
            actor_user_id=row.actor_user_id,
            created_at=row.created_at,
        )
        for row in rows
    ]


@router.get(
    "/{workspace_id}/file-version",
    response_class=Response,
    summary="Read one historical version of a shared file",
    description="Owner/admin only. Returns the archived raw bytes.",
)
async def read_workspace_file_version(
    workspace_id: str,
    path: str = Query(description="Path relative to the shared root."),
    version: int = Query(ge=1, description="Historical version to read."),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    service = _admin_file_service(server, workspace_id, user)
    data, row = service.read_version(path, version)
    media_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
    if media_type.startswith("text/") or media_type in {"application/json", "application/xml"}:
        media_type = f"{media_type}; charset=utf-8"
    return Response(
        content=data,
        media_type=media_type,
        headers={"ETag": f'"{row.version}"', "X-Octop-Sha256": row.sha256},
    )


@router.post(
    "/{workspace_id}/file-restore",
    response_model=WorkspaceFileWriteOut,
    summary="Restore a historical shared file version",
    description=(
        "Owner/admin only. Archives the current file (when present) and writes "
        "the selected version as a new current version."
    ),
)
async def restore_workspace_file_version(
    workspace_id: str,
    body: RestoreWorkspaceFileBody,
    if_match: str | None = Header(default=None, alias="If-Match"),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceFileWriteOut:
    service = _admin_file_service(server, workspace_id, user, write=True)
    row = await service.restore(
        body.path,
        body.version,
        expected_version=_if_match_version(if_match),
        actor_user_id=user.id,
    )
    return WorkspaceFileWriteOut(
        path=row.path, version=row.version, size=row.size, sha256=row.sha256
    )


@router.get(
    "/{workspace_id}/files/{path:path}",
    response_class=Response,
    summary="Read a shared file",
    description="Returns the raw bytes with ETag set to the file version.",
)
async def read_workspace_file(
    workspace_id: str,
    path: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    service = _file_service(server, workspace_id, user, write=False)
    data, row = await service.read_bytes(path)
    media_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
    if media_type.startswith("text/") or media_type in {
        "application/json",
        "application/xml",
    }:
        media_type = f"{media_type}; charset=utf-8"
    return Response(
        content=data,
        media_type=media_type,
        headers={"ETag": f'"{row.version}"', "X-Octop-Sha256": row.sha256},
    )


@router.put(
    "/{workspace_id}/files/{path:path}",
    response_model=WorkspaceFileWriteOut,
    summary="Create or overwrite a shared file",
    description=(
        "Send the raw bytes. Creating a new file needs no If-Match; overwriting "
        "requires If-Match with the current version."
    ),
)
async def write_workspace_file(
    workspace_id: str,
    path: str,
    request: Request,
    if_match: str | None = Header(default=None, alias="If-Match"),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> WorkspaceFileWriteOut:
    service = _file_service(server, workspace_id, user, write=True)
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > MAX_SHARED_FILE_BYTES:
                raise OctopError(
                    ErrorCode.WORKSPACE_FILE_TOO_LARGE,
                    f"shared file exceeds {MAX_SHARED_FILE_BYTES} bytes",
                )
        except ValueError:
            pass
    data = await request.body()
    row = await service.write(
        path,
        data,
        expected_version=_if_match_version(if_match),
        actor_user_id=user.id,
    )
    return WorkspaceFileWriteOut(
        path=row.path, version=row.version, size=row.size, sha256=row.sha256
    )


@router.delete(
    "/{workspace_id}/files/{path:path}",
    status_code=204,
    summary="Delete a shared file or directory",
)
async def delete_workspace_file(
    workspace_id: str,
    path: str,
    if_match: str | None = Header(default=None, alias="If-Match"),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    service = _file_service(server, workspace_id, user, write=True)
    await service.delete(
        path,
        expected_version=_if_match_version(if_match),
        actor_user_id=user.id,
    )
    return Response(status_code=204)
