"""Workspace entities, links and bindings HTTP surface (P4)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from octop.api.deps import current_user, get_server
from octop.infra.ontology.service import EntityService
from octop.infra.workspaces.service import WorkspaceService

router = APIRouter()


class EntityOut(BaseModel):
    entity_id: str
    workspace_id: str
    type_key: str
    entity_key: str
    canonical_name: str
    properties: dict[str, Any]
    pii_masked: bool = Field(
        default=False,
        description="True when any PII field or alias was masked for this caller.",
    )
    status: str
    merged_into: str | None = None
    source_kind: str
    source_ref: str | None = None
    version: int
    created_at: int
    updated_at: int
    aliases: list[str] = Field(default_factory=list)
    bindings: list[dict[str, Any]] = Field(default_factory=list)


class EntityListOut(BaseModel):
    entities: list[EntityOut]
    has_more: bool


class CreateEntityBody(BaseModel):
    type_key: str = Field(description="Ontology type key.")
    properties: dict[str, Any] = Field(description="Shared properties.")
    aliases: list[str] = Field(default_factory=list)
    source_kind: Literal["manual", "app_row", "import", "document", "agent"] = "manual"
    source_ref: str | None = None


class UpdateEntityBody(BaseModel):
    properties: dict[str, Any]
    expected_version: int = Field(ge=1)


class AddAliasBody(BaseModel):
    alias: str = Field(min_length=1, max_length=500)


class CreateLinkBody(BaseModel):
    relation_key: str
    src_entity_id: str
    dst_entity_id: str
    properties: dict[str, Any] = Field(default_factory=dict)


class MergeEntitiesBody(BaseModel):
    winner_entity_id: str
    loser_entity_ids: list[str] = Field(min_length=1)


class BindRecordBody(BaseModel):
    app_id: str
    table_key: str
    row_id: str
    column_name: str = ""
    binding_kind: Literal["record", "reference"] = "record"


def _service(server: Any) -> EntityService:
    return EntityService(server.services)


def _team(server: Any, workspace_id: str) -> None:
    service = WorkspaceService(server.services)
    service.assert_team(service.get(workspace_id))


def _entity_out(item: dict[str, Any]) -> EntityOut:
    return EntityOut(**item)


@router.get(
    "/{workspace_id}/entities",
    response_model=EntityListOut,
    summary="Search entities",
)
async def list_entities(
    workspace_id: str,
    type_key: str | None = Query(default=None),
    q: str | None = Query(default=None, description="Name/key/property substring."),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> EntityListOut:
    _team(server, workspace_id)
    result = _service(server).search(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        type_key=type_key,
        query=q,
        limit=limit,
        offset=offset,
    )
    return EntityListOut(
        entities=[_entity_out(item) for item in result["entities"]],
        has_more=bool(result["has_more"]),
    )


@router.get(
    "/{workspace_id}/data-quality",
    summary="Workspace data-quality report",
    description="Duplicate candidates, orphan entities, types without a source and shared PII.",
)
async def workspace_data_quality(
    workspace_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _team(server, workspace_id)
    return _service(server).data_quality(
        actor_user_id=user.id,
        workspace_id=workspace_id,
    )


@router.post(
    "/{workspace_id}/entities",
    response_model=EntityOut,
    status_code=201,
    summary="Create an entity",
)
async def create_entity(
    workspace_id: str,
    body: CreateEntityBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> EntityOut:
    _team(server, workspace_id)
    return _entity_out(
        _service(server).create(
            actor_user_id=user.id,
            workspace_id=workspace_id,
            type_key=body.type_key,
            properties=body.properties,
            source_kind=body.source_kind,
            source_ref=body.source_ref,
            aliases=body.aliases,
        )
    )


@router.get(
    "/{workspace_id}/entities/{entity_id}",
    response_model=EntityOut,
    summary="Read an entity",
)
async def get_entity(
    workspace_id: str,
    entity_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> EntityOut:
    _team(server, workspace_id)
    return _entity_out(
        _service(server).get(
            actor_user_id=user.id,
            workspace_id=workspace_id,
            entity_id=entity_id,
        )
    )


@router.patch(
    "/{workspace_id}/entities/{entity_id}",
    response_model=EntityOut,
    summary="Update shared entity properties",
    description="The key property is immutable; pass ``expected_version`` for CAS.",
)
async def update_entity(
    workspace_id: str,
    entity_id: str,
    body: UpdateEntityBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> EntityOut:
    _team(server, workspace_id)
    return _entity_out(
        _service(server).update(
            actor_user_id=user.id,
            workspace_id=workspace_id,
            entity_id=entity_id,
            properties=body.properties,
            expected_version=body.expected_version,
        )
    )


@router.delete(
    "/{workspace_id}/entities/{entity_id}",
    status_code=204,
    summary="Delete an entity",
)
async def delete_entity(
    workspace_id: str,
    entity_id: str,
    force: bool = Query(default=False),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    _team(server, workspace_id)
    _service(server).delete(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        entity_id=entity_id,
        force=force,
    )
    return Response(status_code=204)


@router.post(
    "/{workspace_id}/entities/{entity_id}/aliases",
    summary="Add an entity alias",
)
async def add_entity_alias(
    workspace_id: str,
    entity_id: str,
    body: AddAliasBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _team(server, workspace_id)
    return _service(server).add_alias(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        entity_id=entity_id,
        alias=body.alias,
    )


@router.get(
    "/{workspace_id}/entities/{entity_id}/links",
    summary="List entity relations",
)
async def list_entity_links(
    workspace_id: str,
    entity_id: str,
    direction: Literal["both", "in", "out"] = "both",
    relation_key: str | None = None,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[dict[str, Any]]:
    _team(server, workspace_id)
    return _service(server).links(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        entity_id=entity_id,
        direction=direction,
        relation_key=relation_key,
    )


@router.get(
    "/{workspace_id}/entities/{entity_id}/neighbors",
    summary="Read the entity neighborhood",
)
async def entity_neighbors(
    workspace_id: str,
    entity_id: str,
    depth: int = Query(default=1, ge=1, le=3),
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _team(server, workspace_id)
    return _service(server).neighbors(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        entity_id=entity_id,
        depth=depth,
    )


@router.post(
    "/{workspace_id}/links",
    summary="Create an entity relation",
)
async def create_entity_link(
    workspace_id: str,
    body: CreateLinkBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _team(server, workspace_id)
    return _service(server).link(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        relation_key=body.relation_key,
        src_entity_id=body.src_entity_id,
        dst_entity_id=body.dst_entity_id,
        properties=body.properties,
    )


@router.delete(
    "/{workspace_id}/links/{link_id}",
    status_code=204,
    summary="Delete an entity relation",
)
async def delete_entity_link(
    workspace_id: str,
    link_id: str,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> Response:
    _team(server, workspace_id)
    _service(server).unlink(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        link_id=link_id,
    )
    return Response(status_code=204)


@router.post(
    "/{workspace_id}/entities/merge",
    response_model=EntityOut,
    summary="Merge entities",
    description="Owner/admin only. Bindings and links move to the winner.",
)
async def merge_entities(
    workspace_id: str,
    body: MergeEntitiesBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> EntityOut:
    _team(server, workspace_id)
    return _entity_out(
        _service(server).merge(
            actor_user_id=user.id,
            workspace_id=workspace_id,
            winner_entity_id=body.winner_entity_id,
            loser_entity_ids=body.loser_entity_ids,
        )
    )


@router.post(
    "/{workspace_id}/entities/{entity_id}/bindings",
    summary="Bind a MiniApp record to an entity",
)
async def bind_entity_record(
    workspace_id: str,
    entity_id: str,
    body: BindRecordBody,
    user: Any = Depends(current_user),
    server: Any = Depends(get_server),
) -> dict[str, Any]:
    _team(server, workspace_id)
    return _service(server).bind_record(
        actor_user_id=user.id,
        workspace_id=workspace_id,
        entity_id=entity_id,
        app_id=body.app_id,
        table_key=body.table_key,
        row_id=body.row_id,
        column_name=body.column_name,
        binding_kind=body.binding_kind,
    )
