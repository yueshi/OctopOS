"""Workspace Pack export/import (ontology + entities + links + memory metadata)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.workspaces.pack import WorkspacePackService
from octop.infra.workspaces.service import WorkspaceService

router = APIRouter()


class ImportPackBody(BaseModel):
    pack: dict[str, Any] = Field(description="Pack payload from GET /pack.")
    dry_run: bool = Field(default=True, description="Validate without writing.")


def _service(server: Any, workspace_id: str) -> WorkspacePackService:
    service = WorkspaceService(server.services)
    workspace = service.get(workspace_id)
    service.assert_team(workspace)
    return WorkspacePackService(server.services, workspace)


@router.get(
    "/{workspace_id}/pack",
    summary="Export a workspace pack",
    description=(
        "Owner/admin only. Contains ontology, entities, aliases, links, memory "
        "entries and a file manifest; file bytes are not included."
    ),
)
async def export_workspace_pack(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return _service(server, workspace_id).export(actor_user_id=user.id)


@router.post(
    "/{workspace_id}/pack/import",
    summary="Import a workspace pack",
    description=(
        "Owner/admin only. The ontology becomes a new active version; existing "
        "entity keys are skipped. ``dry_run`` defaults to true."
    ),
)
async def import_workspace_pack(
    workspace_id: str,
    body: ImportPackBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    return _service(server, workspace_id).import_pack(
        actor_user_id=user.id,
        pack=body.pack,
        dry_run=body.dry_run,
    )


__all__ = ["router"]
