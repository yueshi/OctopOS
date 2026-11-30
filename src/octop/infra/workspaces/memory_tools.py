"""Agent tools for shared workspace memory (P3-5).

Search is allowed for every caller who can use the agent; writes require a
foreground turn (a cron/subagent background turn cannot silently write as its
creator) and an active workspace membership.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Annotated, Any

from langchain_core.tools import StructuredTool
from pydantic import Field

from octop.infra.db.repos.workspace_memory import SOURCE_KIND_AGENT
from octop.infra.errors import OctopError
from octop.infra.workspaces.memory import WorkspaceMemoryService
from octop.infra.workspaces.tool_identity import (
    active_actor,
    is_background_turn,
    resolve_tool_actor,
    team_workspace,
)

if TYPE_CHECKING:
    from octop.infra.db.services import SharedServices

WORKSPACE_MEMORY_TOOL_NAMES: tuple[str, ...] = (
    "workspace_memory_search",
    "workspace_memory_add",
    "workspace_memory_delete",
)


def _ok(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _error(message: str) -> str:
    return _ok({"error": message})


def build_workspace_memory_tools(
    *,
    services: SharedServices,
    workspace_id: str | None,
    agent_id: str,
) -> list[StructuredTool]:
    """Return memory tools bound to the agent's team workspace."""

    def _service() -> tuple[WorkspaceMemoryService, int]:
        actor = active_actor(services, resolve_tool_actor())
        workspace = team_workspace(services, workspace_id)
        return WorkspaceMemoryService(services, workspace), actor

    async def workspace_memory_search(
        query: Annotated[str, Field(description="What to recall from workspace memory.")],
        limit: Annotated[int, Field(description="Maximum entries to return.")] = 10,
    ) -> str:
        try:
            service, actor = _service()
            entries = service.search(actor_user_id=actor, query=query, limit=limit)
            return _ok({"entries": entries})
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def workspace_memory_add(
        content: Annotated[str, Field(description="The fact or note to remember.")],
        summary: Annotated[str, Field(description="Short label; optional.")] = "",
    ) -> str:
        try:
            if is_background_turn():
                raise ValueError(
                    "background/cron turns cannot write workspace memory; "
                    "report the finding and let the user confirm it"
                )
            service, actor = _service()
            return _ok(
                service.add(
                    actor_user_id=actor,
                    content=content,
                    summary=summary,
                    source_kind=SOURCE_KIND_AGENT,
                    source_ref=agent_id,
                )
            )
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    async def workspace_memory_delete(
        entry_id: Annotated[str, Field(description="Memory entry id to delete.")],
    ) -> str:
        try:
            if is_background_turn():
                raise ValueError("background/cron turns cannot delete workspace memory")
            service, actor = _service()
            service.delete(actor_user_id=actor, entry_id=entry_id)
            return _ok({"entry_id": entry_id, "deleted": True})
        except (OctopError, ValueError) as exc:
            return _error(str(exc))

    return [
        StructuredTool.from_function(
            coroutine=workspace_memory_search,
            name="workspace_memory_search",
            description=(
                "Search the team workspace's shared memory for facts, rules and "
                "prior decisions. Use it before asking the user to repeat context."
            ),
        ),
        StructuredTool.from_function(
            coroutine=workspace_memory_add,
            name="workspace_memory_add",
            description=(
                "Store one durable fact or rule in the team workspace's shared "
                "memory. Duplicate content is deduplicated."
            ),
        ),
        StructuredTool.from_function(
            coroutine=workspace_memory_delete,
            name="workspace_memory_delete",
            description="Soft-delete one shared workspace memory entry by id.",
        ),
    ]


__all__ = [
    "WORKSPACE_MEMORY_TOOL_NAMES",
    "build_workspace_memory_tools",
]
