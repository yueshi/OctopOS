"""Agent tools for the workspace Entity Center (P4)."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Annotated, Any

from langchain_core.tools import StructuredTool
from pydantic import Field

from octop.infra.errors import OctopError
from octop.infra.ontology.service import EntityService, OntologyService
from octop.infra.workspaces.tool_identity import (
    active_actor,
    is_background_turn,
    resolve_tool_actor,
    team_workspace,
)

if TYPE_CHECKING:
    from octop.infra.db.services import SharedServices

ENTITY_TOOL_NAMES: tuple[str, ...] = (
    "entity_search",
    "entity_get",
    "entity_links",
    "entity_create",
    "entity_update",
    "entity_link",
    "entity_unlink",
    "entity_merge",
    "entity_delete",
    "ontology_get",
    "ontology_propose",
)


def _ok(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _error(message: str) -> str:
    return _ok({"error": message})


def build_entity_tools(
    *,
    services: SharedServices,
    workspace_id: str | None,
    agent_id: str,
) -> list[StructuredTool]:
    """Return Entity Center tools bound to the agent's team workspace."""

    def _context() -> tuple[EntityService, OntologyService, int, str]:
        actor = active_actor(services, resolve_tool_actor())
        workspace = team_workspace(services, workspace_id)
        return (
            EntityService(services),
            OntologyService(services),
            actor,
            workspace.workspace_id,
        )

    def _deny_background() -> None:
        if is_background_turn():
            raise ValueError("background/cron turns cannot write Entity Center data")

    async def entity_search(
        type_key: Annotated[str | None, Field(description="Entity type key.")] = None,
        query: Annotated[str, Field(description="Name, key or property text.")] = "",
        limit: Annotated[int, Field(description="Maximum rows.")] = 20,
    ) -> str:
        try:
            entities, _ontologies, actor, ws = _context()
            return _ok(
                entities.search(
                    actor_user_id=actor,
                    workspace_id=ws,
                    type_key=type_key,
                    query=query or None,
                    limit=limit,
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_get(
        entity_id: Annotated[str, Field(description="Entity id (ent_…).")],
    ) -> str:
        try:
            entities, _ontologies, actor, ws = _context()
            return _ok(entities.get(actor_user_id=actor, workspace_id=ws, entity_id=entity_id))
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_links(
        entity_id: Annotated[str, Field(description="Entity id.")],
        direction: Annotated[str, Field(description="both | in | out")] = "both",
    ) -> str:
        try:
            entities, _ontologies, actor, ws = _context()
            return _ok(
                entities.links(
                    actor_user_id=actor,
                    workspace_id=ws,
                    entity_id=entity_id,
                    direction=direction if direction in {"both", "in", "out"} else "both",
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_create(
        type_key: Annotated[str, Field(description="Ontology type key.")],
        properties: Annotated[dict[str, Any], Field(description="Shared properties.")],
        aliases: Annotated[list[str] | None, Field(description="Optional aliases.")] = None,
    ) -> str:
        try:
            _deny_background()
            entities, _ontologies, actor, ws = _context()
            return _ok(
                entities.create(
                    actor_user_id=actor,
                    workspace_id=ws,
                    type_key=type_key,
                    properties=properties,
                    source_kind="agent",
                    source_ref=agent_id,
                    aliases=aliases or [],
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_update(
        entity_id: Annotated[str, Field(description="Entity id.")],
        properties: Annotated[dict[str, Any], Field(description="Changed properties.")],
        expected_version: Annotated[int, Field(description="Current entity version.")],
    ) -> str:
        try:
            _deny_background()
            entities, _ontologies, actor, ws = _context()
            return _ok(
                entities.update(
                    actor_user_id=actor,
                    workspace_id=ws,
                    entity_id=entity_id,
                    properties=properties,
                    expected_version=expected_version,
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_link(
        relation_key: Annotated[str, Field(description="Ontology relation key.")],
        src_entity_id: Annotated[str, Field(description="Source entity id.")],
        dst_entity_id: Annotated[str, Field(description="Target entity id.")],
    ) -> str:
        try:
            _deny_background()
            entities, _ontologies, actor, ws = _context()
            return _ok(
                entities.link(
                    actor_user_id=actor,
                    workspace_id=ws,
                    relation_key=relation_key,
                    src_entity_id=src_entity_id,
                    dst_entity_id=dst_entity_id,
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_unlink(
        link_id: Annotated[str, Field(description="Relation id.")],
    ) -> str:
        try:
            _deny_background()
            entities, _ontologies, actor, ws = _context()
            entities.unlink(actor_user_id=actor, workspace_id=ws, link_id=link_id)
            return _ok({"link_id": link_id, "deleted": True})
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_merge(
        winner_entity_id: Annotated[str, Field(description="Winning entity id.")],
        loser_entity_ids: Annotated[list[str], Field(description="Entities to merge.")],
    ) -> str:
        try:
            _deny_background()
            entities, _ontologies, actor, ws = _context()
            return _ok(
                entities.merge(
                    actor_user_id=actor,
                    workspace_id=ws,
                    winner_entity_id=winner_entity_id,
                    loser_entity_ids=loser_entity_ids,
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def entity_delete(
        entity_id: Annotated[str, Field(description="Entity id.")],
        force: Annotated[bool, Field(description="Delete despite bindings/links.")] = False,
    ) -> str:
        try:
            _deny_background()
            entities, _ontologies, actor, ws = _context()
            entities.delete(
                actor_user_id=actor,
                workspace_id=ws,
                entity_id=entity_id,
                force=force,
            )
            return _ok({"entity_id": entity_id, "deleted": True})
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def ontology_get() -> str:
        try:
            _entities, ontologies, _actor, ws = _context()
            return _ok(ontologies.active(ws).to_dict())
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def ontology_propose(
        schema: Annotated[dict[str, Any], Field(description="Full ontology JSON draft.")],
    ) -> str:
        try:
            _deny_background()
            _entities, ontologies, actor, ws = _context()
            row = ontologies.propose(
                actor_user_id=actor,
                workspace_id=ws,
                ontology_json=schema,
            )
            return _ok(
                {
                    "ontology_id": row.ontology_id,
                    "version": row.version,
                    "status": row.status,
                }
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    return [
        StructuredTool.from_function(
            coroutine=entity_search,
            name="entity_search",
            description="Search workspace entities by type, name, key or property text.",
        ),
        StructuredTool.from_function(
            coroutine=entity_get,
            name="entity_get",
            description="Read one entity with aliases and MiniApp bindings.",
        ),
        StructuredTool.from_function(
            coroutine=entity_links,
            name="entity_links",
            description="List relations around one entity.",
        ),
        StructuredTool.from_function(
            coroutine=entity_create,
            name="entity_create",
            description="Create a workspace entity from the active ontology.",
        ),
        StructuredTool.from_function(
            coroutine=entity_update,
            name="entity_update",
            description="Update shared entity properties with an expected version.",
        ),
        StructuredTool.from_function(
            coroutine=entity_link,
            name="entity_link",
            description="Create an ontology-validated relation between entities.",
        ),
        StructuredTool.from_function(
            coroutine=entity_unlink,
            name="entity_unlink",
            description="Delete one entity relation.",
        ),
        StructuredTool.from_function(
            coroutine=entity_merge,
            name="entity_merge",
            description="Merge entities (owner/admin only; destructive).",
        ),
        StructuredTool.from_function(
            coroutine=entity_delete,
            name="entity_delete",
            description="Soft-delete an entity (owner/admin only).",
        ),
        StructuredTool.from_function(
            coroutine=ontology_get,
            name="ontology_get",
            description="Read the active workspace ontology.",
        ),
        StructuredTool.from_function(
            coroutine=ontology_propose,
            name="ontology_propose",
            description="Create an ontology draft; publishing stays in the dashboard.",
        ),
    ]


__all__ = ["ENTITY_TOOL_NAMES", "build_entity_tools"]
