"""Independent entity label resolver for MiniApp rows and page bridges.

The resolver never expands labels for callers outside the workspace: the API
layer checks workspace membership first, and this helper only returns what the
EntityService already permits for that caller.
"""

from __future__ import annotations

from typing import Any

from octop.infra.errors import OctopError
from octop.infra.ontology.service import EntityService


class EntityLabelResolver:
    def __init__(self, services: Any) -> None:
        self._entities = EntityService(services)

    def resolve(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_ids: list[str],
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for entity_id in dict.fromkeys(entity_ids):
            try:
                item = self._entities.get(
                    actor_user_id=actor_user_id,
                    workspace_id=workspace_id,
                    entity_id=entity_id,
                )
            except OctopError:
                continue
            out.append(
                {
                    "entity_id": str(item["entity_id"]),
                    "type_key": str(item["type_key"]),
                    "label": str(item["canonical_name"] or item["entity_key"]),
                }
            )
        return out


__all__ = ["EntityLabelResolver"]
