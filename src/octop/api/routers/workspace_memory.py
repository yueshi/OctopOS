"""Workspace memory HTTP surface (team workspaces only)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.db.repos.workspace_memory import MEMORY_STATUSES
from octop.infra.workspaces.memory import WorkspaceMemoryService
from octop.infra.workspaces.service import WorkspaceService

router = APIRouter()

MemoryStatus = Literal["active", "needs_review", "deprecated", "deleted"]


class MemoryEntryOut(BaseModel):
    entry_id: str
    workspace_id: str
    content: str = Field(description="Entry text; PII may be masked for members/viewers.")
    summary: str = ""
    source_kind: str = Field(description="manual | agent | import | system")
    source_ref: str | None = None
    author_user_id: int | None = None
    status: MemoryStatus
    pii: bool = Field(description="The entry was marked or detected as PII.")
    pii_masked: bool = Field(default=False, description="Content was masked for this caller.")
    atom_id: str | None = Field(default=None, description="Optional semantic index atom id.")
    deduplicated: bool = Field(
        default=False, description="True when an identical entry already existed."
    )
    created_at: int
    updated_at: int


class MemoryListOut(BaseModel):
    entries: list[MemoryEntryOut]
    has_more: bool = False


class AddMemoryBody(BaseModel):
    content: str = Field(min_length=1, max_length=20_000, description="Memory text.")
    summary: str = Field(default="", max_length=4_000, description="Short label.")
    pii: bool | None = Field(
        default=None,
        description="Explicit PII flag; omit to use automatic detection.",
    )
    source_kind: Literal["manual", "agent", "import", "system"] = "manual"
    status: Literal["active", "needs_review", "deprecated"] | None = None


class ReviewMemoryBody(BaseModel):
    status: Literal["active", "needs_review", "deprecated"]


class ReindexOut(BaseModel):
    indexed: int
    candidates: int


class CleanupMemoryBody(BaseModel):
    older_than_days: int = Field(default=90, ge=1, le=3650)
    statuses: list[MemoryStatus] = Field(
        default=["deprecated"],
        description="Statuses eligible for cleanup.",
    )
    dry_run: bool = Field(default=True, description="Only list candidates.")


def _service(server: Any, workspace_id: str) -> WorkspaceMemoryService:
    workspace = WorkspaceService(server.services).get(workspace_id)
    WorkspaceService(server.services).assert_team(workspace)
    return WorkspaceMemoryService(server.services, workspace)


def _entry_out(item: dict[str, Any]) -> MemoryEntryOut:
    return MemoryEntryOut(**item)


@router.get(
    "/{workspace_id}/memory",
    response_model=MemoryListOut,
    summary="Search or list workspace memory",
    description=(
        "Team workspaces only. Search uses the FTS index; without ``q`` the "
        "newest active entries are listed. Viewers never receive PII bodies."
    ),
)
async def list_workspace_memory(
    workspace_id: str,
    q: str | None = Query(default=None, description="Full-text query."),
    limit: int = Query(default=20, ge=1, le=100, description="Maximum entries."),
    offset: int = Query(default=0, ge=0, description="Pagination offset."),
    status: MemoryStatus | None = Query(
        default="active",
        description="Filter by status; omit to include every status.",
    ),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> MemoryListOut:
    service = _service(server, workspace_id)
    if q is not None and q.strip():
        entries = service.search(actor_user_id=user.id, query=q, limit=limit)
        return MemoryListOut(entries=[_entry_out(item) for item in entries])
    entries, has_more = service.list_entries(
        actor_user_id=user.id,
        limit=limit,
        offset=offset,
        status=status,
    )
    return MemoryListOut(entries=[_entry_out(item) for item in entries], has_more=has_more)


@router.post(
    "/{workspace_id}/memory",
    response_model=MemoryEntryOut,
    status_code=201,
    summary="Add a workspace memory entry",
    description=(
        "Member+ and active workspaces only. Duplicate content returns the "
        "existing entry with ``deduplicated=true``."
    ),
)
async def add_workspace_memory(
    workspace_id: str,
    body: AddMemoryBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> MemoryEntryOut:
    entry = _service(server, workspace_id).add(
        actor_user_id=user.id,
        content=body.content,
        summary=body.summary,
        pii=body.pii,
        source_kind=body.source_kind,
        status=body.status,
    )
    return _entry_out(entry)


@router.patch(
    "/{workspace_id}/memory/{entry_id}",
    response_model=MemoryEntryOut,
    summary="Review a workspace memory entry",
    description="Owner/admin only; deprecating also removes the semantic atom.",
)
async def review_workspace_memory(
    workspace_id: str,
    entry_id: str,
    body: ReviewMemoryBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> MemoryEntryOut:
    entry = _service(server, workspace_id).review(
        actor_user_id=user.id,
        entry_id=entry_id,
        status=body.status,
    )
    return _entry_out(entry)


@router.delete(
    "/{workspace_id}/memory/{entry_id}",
    status_code=204,
    summary="Delete a workspace memory entry",
    description="Soft delete. Members may delete their own entries; admins may delete any.",
)
async def delete_workspace_memory(
    workspace_id: str,
    entry_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    _service(server, workspace_id).delete(actor_user_id=user.id, entry_id=entry_id)
    return Response(status_code=204)


@router.get(
    "/{workspace_id}/memory/export",
    summary="Export workspace memory",
    description="JSON export using the caller's role for PII masking.",
)
async def export_workspace_memory(
    workspace_id: str,
    status: MemoryStatus | None = Query(default=None),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return _service(server, workspace_id).export_entries(
        actor_user_id=user.id,
        status=status,
    )


@router.post(
    "/{workspace_id}/memory/cleanup",
    summary="Clean up old workspace memory",
    description=(
        "Owner/admin only. Soft-deletes entries in the given statuses older "
        "than the cutoff; ``dry_run`` defaults to true."
    ),
)
async def cleanup_workspace_memory(
    workspace_id: str,
    body: CleanupMemoryBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return _service(server, workspace_id).cleanup(
        actor_user_id=user.id,
        older_than_days=body.older_than_days,
        statuses=tuple(body.statuses),
        dry_run=body.dry_run,
    )


@router.post(
    "/{workspace_id}/memory/reindex",
    response_model=ReindexOut,
    summary="Rebuild missing semantic atoms",
    description="Owner/admin only. FTS stays authoritative; atoms are optional.",
)
async def reindex_workspace_memory(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> ReindexOut:
    result = _service(server, workspace_id).reindex(actor_user_id=user.id)
    return ReindexOut(**result)


__all__ = ["MEMORY_STATUSES", "router"]
