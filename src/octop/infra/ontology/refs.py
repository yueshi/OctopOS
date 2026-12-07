"""Validation for ``entity_ref`` property values."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from octop.infra.db.repos.entities import ENTITY_STATUS_ACTIVE, ENTITY_STATUS_MERGED
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.schema import TypeSpec

EntityLookup = Callable[[str], Any]


def validate_entity_refs(
    spec: TypeSpec,
    values: dict[str, Any],
    *,
    lookup: EntityLookup,
) -> None:
    """Validate all ``entity_ref`` properties in *values*.

    The caller supplies a workspace-scoped lookup (same DB connection for
    transactional writers) so a cross-workspace id cannot resolve.
    """
    for key, prop in spec.properties.items():
        if prop.type != "entity_ref" or key not in values:
            continue
        entity_id = str(values[key] or "").strip()
        if not entity_id:
            continue
        row = lookup(entity_id)
        if row is None:
            raise OctopError(
                ErrorCode.ENTITY_REF_INVALID,
                f"entity_ref {key!r} points to a missing entity",
                details={"property": key, "entity_id": entity_id},
            )
        if row.status == ENTITY_STATUS_MERGED:
            raise OctopError(
                ErrorCode.ENTITY_MERGED,
                f"entity_ref {key!r} points to a merged entity",
                details={"property": key, "winner": row.merged_into},
            )
        if row.status != ENTITY_STATUS_ACTIVE:
            raise OctopError(
                ErrorCode.ENTITY_REF_INVALID,
                f"entity_ref {key!r} points to an inactive entity",
                details={"property": key, "entity_id": entity_id},
            )
        if prop.entity_type and row.type_key != prop.entity_type:
            raise OctopError(
                ErrorCode.ENTITY_REF_INVALID,
                f"entity_ref {key!r} expects type {prop.entity_type!r}",
                details={"property": key, "entity_id": entity_id},
            )


__all__ = ["EntityLookup", "validate_entity_refs"]
