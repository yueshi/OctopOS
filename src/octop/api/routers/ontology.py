"""Workspace ontology HTTP surface (P4)."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.ontology.service import OntologyService
from octop.infra.workspaces.service import WorkspaceService

router = APIRouter()


class OntologyVersionOut(BaseModel):
    ontology_id: str
    workspace_id: str
    version: int
    status: str
    created_by: int
    created_at: int
    activated_at: int | None = None


class OntologyActiveOut(OntologyVersionOut):
    definition: dict[str, Any] = Field(description="Parsed ontology JSON.")


class SaveOntologyBody(BaseModel):
    definition: dict[str, Any] = Field(description="Full ontology JSON including version.")
    activate: bool = Field(default=False, description="Publish immediately (owner/admin).")
    allow_breaking: bool = Field(default=False, description="Allow breaking changes.")


class ActivateOntologyBody(BaseModel):
    allow_breaking: bool = False


def _service(server: Any) -> OntologyService:
    return OntologyService(server.services)


def _team(server: Any, workspace_id: str) -> None:
    WorkspaceService(server.services).assert_team(
        WorkspaceService(server.services).get(workspace_id)
    )


def _version_out(row: Any) -> OntologyVersionOut:
    return OntologyVersionOut(
        ontology_id=row.ontology_id,
        workspace_id=row.workspace_id,
        version=row.version,
        status=row.status,
        created_by=row.created_by,
        created_at=row.created_at,
        activated_at=row.activated_at,
    )


@router.get(
    "/{workspace_id}/ontology",
    response_model=OntologyActiveOut,
    summary="Read the active workspace ontology",
)
async def get_active_ontology(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> OntologyActiveOut:
    _team(server, workspace_id)
    WorkspaceService(server.services).require_member(workspace_id, user.id)
    row = _service(server).active_row(workspace_id)
    return OntologyActiveOut(
        **_version_out(row).model_dump(),
        definition=json.loads(row.schema_json),
    )


@router.get(
    "/{workspace_id}/ontology/versions",
    response_model=list[OntologyVersionOut],
    summary="List ontology versions",
)
async def list_ontology_versions(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[OntologyVersionOut]:
    _team(server, workspace_id)
    WorkspaceService(server.services).require_member(workspace_id, user.id)
    return [_version_out(row) for row in _service(server).list_versions(workspace_id)]


@router.post(
    "/{workspace_id}/ontology",
    response_model=OntologyVersionOut,
    status_code=201,
    summary="Propose or publish an ontology version",
    description=(
        "Members may create a draft; publishing requires owner/admin and is "
        "rejected for breaking changes unless ``allow_breaking`` is set."
    ),
)
async def save_ontology(
    workspace_id: str,
    body: SaveOntologyBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> OntologyVersionOut:
    _team(server, workspace_id)
    service = _service(server)
    if body.activate:
        row = service.save_and_activate(
            actor_user_id=user.id,
            workspace_id=workspace_id,
            ontology_json=body.definition,
            allow_breaking=body.allow_breaking,
        )
    else:
        row = service.propose(
            actor_user_id=user.id,
            workspace_id=workspace_id,
            ontology_json=body.definition,
        )
    return _version_out(row)


@router.post(
    "/{workspace_id}/ontology/{version}/activate",
    response_model=OntologyVersionOut,
    summary="Publish an ontology version",
)
async def activate_ontology(
    workspace_id: str,
    version: int,
    body: ActivateOntologyBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> OntologyVersionOut:
    _team(server, workspace_id)
    row = _service(server).activate(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        version=version,
        allow_breaking=body.allow_breaking,
    )
    return _version_out(row)
