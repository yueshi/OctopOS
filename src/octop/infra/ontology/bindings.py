"""MiniApp row ↔ entity binding writer (P4-4).

The hook runs inside the same DB transaction as the app-row write. It:

* validates ``entity_ref`` columns against the entity store;
* for ``entity_mode=source`` upserts the entity and maps shared properties;
* for ``entity_mode=projection`` enforces read-only mapped properties;
* always upserts the row/column binding and removes bindings on delete.
"""

from __future__ import annotations

import hashlib
import json
from decimal import Decimal, InvalidOperation
from typing import Any

from octop.infra.apps.models import Column
from octop.infra.db.repos.apps import EntityRowHook, LightAppRepo
from octop.infra.db.repos.entities import (
    BINDING_KIND_RECORD,
    BINDING_KIND_REFERENCE,
    ENTITY_STATUS_ACTIVE,
    ENTITY_STATUS_MERGED,
    EntityRepo,
)
from octop.infra.db.repos.ontology import OntologyRepo
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.refs import validate_entity_refs
from octop.infra.ontology.schema import PropertySpec, parse_ontology
from octop.infra.ontology.validator import (
    canonical_name,
    normalize_entity_key,
    normalize_property_value,
    validate_properties,
)
from octop.infra.workspaces.quotas import MAX_WORKSPACE_ENTITIES, quota_error

_TRUE_TEXT = frozenset({"true", "1", "yes", "y", "on"})
_FALSE_TEXT = frozenset({"false", "0", "no", "n", "off"})


def _coerce_app_property(spec: PropertySpec, value: Any) -> Any:
    """Adapt a MiniApp row value (usually text) to the ontology type."""
    if spec.type == "boolean" and isinstance(value, str):
        text = value.strip().lower()
        if text in _TRUE_TEXT:
            return True
        if text in _FALSE_TEXT:
            return False
    return value


def _app_property_matches(spec: PropertySpec, incoming: Any, current: Any) -> bool:
    """Compare a MiniApp row value with the stored ontology property."""
    coerced = _coerce_app_property(spec, str(incoming).strip())
    if spec.type == "decimal":
        try:
            return Decimal(str(coerced)) == Decimal(str(current))
        except (InvalidOperation, ValueError):
            return False
    if spec.type == "boolean":
        return isinstance(coerced, bool) and coerced == bool(current)
    try:
        return bool(normalize_property_value(spec, coerced) == current)
    except OctopError:
        return False


def _table_columns(schema_json: str) -> list[Column]:
    try:
        payload = json.loads(schema_json or "{}")
    except (TypeError, ValueError):
        return []
    if isinstance(payload, dict):
        raw_columns = payload.get("columns")
    elif isinstance(payload, list):
        raw_columns = payload
    else:
        return []
    out: list[Column] = []
    for raw in raw_columns or []:
        if isinstance(raw, dict):
            out.append(
                Column(
                    name=str(raw.get("name") or ""),
                    label=str(raw.get("label") or raw.get("name") or ""),
                    type=str(raw.get("type") or "string"),
                    entity_type=str(raw.get("entity_type")) if raw.get("entity_type") else None,
                )
            )
    return out


class EntityRowWriter:
    def __init__(
        self,
        *,
        app_repo: LightAppRepo,
        entity_repo: EntityRepo,
        ontology_repo: OntologyRepo,
    ) -> None:
        self._app_repo = app_repo
        self._entities = entity_repo
        self._ontologies = ontology_repo

    def hook_for(
        self,
        *,
        app_id: str,
        workspace_id: str | None,
        table_key: str,
    ) -> EntityRowHook | None:
        table = self._app_repo.get_table(app_id, table_key)
        if table is None or not workspace_id:
            return None
        columns = _table_columns(table.schema_json)
        ref_columns = [column for column in columns if column.type == "entity_ref"]
        if table.entity_mode == "none" and not table.entity_type and not ref_columns:
            return None
        binding = (
            str(table.entity_type)
            if table.entity_type and table.entity_mode in {"source", "projection"}
            else None
        )
        if binding is not None:
            active = self._ontologies.get_active(workspace_id)
            if active is None:
                raise OctopError(ErrorCode.ONTOLOGY_NOT_FOUND, "no active ontology")
            if (
                table.entity_ontology_version is not None
                and table.entity_ontology_version != active.version
            ):
                raise OctopError(
                    ErrorCode.ENTITY_BINDING_INVALID,
                    "the table binding targets an older ontology version",
                )
            return self._make_hook(
                app_id=app_id,
                workspace_id=workspace_id,
                table_key=table_key,
                entity_type=binding,
                entity_mode=table.entity_mode,
                key_json=table.entity_key_json,
                map_json=table.entity_map_json,
                columns=columns,
                ref_columns=ref_columns,
            )
        return self._make_hook(
            app_id=app_id,
            workspace_id=workspace_id,
            table_key=table_key,
            entity_type=None,
            entity_mode="none",
            key_json="[]",
            map_json="{}",
            columns=columns,
            ref_columns=ref_columns,
        )

    def _make_hook(
        self,
        *,
        app_id: str,
        workspace_id: str,
        table_key: str,
        entity_type: str | None,
        entity_mode: str,
        key_json: str,
        map_json: str,
        columns: list[Column],
        ref_columns: list[Column],
    ) -> EntityRowHook:
        try:
            key_columns = json.loads(key_json or "[]")
        except (TypeError, ValueError):
            key_columns = []
        try:
            column_map = json.loads(map_json or "{}")
        except (TypeError, ValueError):
            column_map = {}
        if not isinstance(key_columns, list):
            key_columns = []
        if not isinstance(column_map, dict):
            column_map = {}

        def hook(
            conn: Any,
            row_id: str,
            values: dict[str, str],
            old_values: dict[str, str] | None,
            deleted: bool,
        ) -> None:
            self._entities.delete_bindings_for_row_conn(
                conn, app_id=app_id, table_key=table_key, row_id=row_id
            )
            if deleted:
                return
            for column in ref_columns:
                ref = str(values.get(column.name) or "").strip()
                if not ref:
                    continue
                entity = self._entities.get_conn(conn, workspace_id, ref)
                if entity is None:
                    raise OctopError(
                        ErrorCode.ENTITY_REF_INVALID,
                        f"entity_ref {column.name!r} points to a missing entity",
                    )
                if entity.status == ENTITY_STATUS_MERGED:
                    raise OctopError(
                        ErrorCode.ENTITY_MERGED,
                        f"entity_ref {column.name!r} points to a merged entity",
                        details={"winner": entity.merged_into},
                    )
                if entity.status != ENTITY_STATUS_ACTIVE:
                    raise OctopError(
                        ErrorCode.ENTITY_REF_INVALID,
                        f"entity_ref {column.name!r} points to an inactive entity",
                    )
                if column.entity_type and entity.type_key != column.entity_type:
                    raise OctopError(
                        ErrorCode.ENTITY_REF_INVALID,
                        f"entity_ref {column.name!r} expects type {column.entity_type!r}",
                    )
                self._entities.upsert_binding_conn(
                    conn,
                    workspace_id=workspace_id,
                    entity_id=entity.entity_id,
                    app_id=app_id,
                    table_key=table_key,
                    row_id=row_id,
                    column_name=column.name,
                    binding_kind=BINDING_KIND_REFERENCE,
                )
            if entity_type is None or entity_mode not in {"source", "projection"}:
                return
            active = self._ontologies.get_active(workspace_id)
            if active is None:
                raise OctopError(ErrorCode.ONTOLOGY_NOT_FOUND, "no active ontology")
            ontology = parse_ontology(json.loads(active.schema_json))
            spec = ontology.type(entity_type)
            # Only mapped app columns that exist in the table schema.
            names = {column.name for column in columns}
            mapping = {
                str(column): str(prop)
                for column, prop in column_map.items()
                if str(column) in names and str(prop) in spec.properties
            }
            key_column = next(
                (column for column, prop in mapping.items() if prop == spec.key_property),
                None,
            )
            if key_column is None and len(key_columns) == 1:
                key_column = str(key_columns[0])
            if not key_column:
                raise OctopError(
                    ErrorCode.ENTITY_BINDING_INVALID,
                    "the table binding does not map the ontology key property",
                )
            if key_column not in mapping:
                mapping[key_column] = spec.key_property
            key_value = str(values.get(key_column) or "").strip()
            if not key_value:
                raise OctopError(
                    ErrorCode.ENTITY_PROPERTY_INVALID,
                    f"entity key column {key_column!r} is empty",
                )
            entity_key = normalize_entity_key(spec, key_value)
            if old_values:
                old_key = str(old_values.get(key_column) or "").strip()
                if old_key and normalize_entity_key(spec, old_key) != entity_key:
                    raise OctopError(
                        ErrorCode.ENTITY_KEY_IMMUTABLE,
                        "the entity key column cannot be changed",
                    )
            properties = {
                prop_key: _coerce_app_property(
                    spec.properties[prop_key],
                    values.get(app_column) or "",
                )
                for app_column, prop_key in mapping.items()
                if str(values.get(app_column) or "").strip()
            }
            existing = self._entities.find_active_key_conn(
                conn, workspace_id, entity_type, entity_key
            )
            if entity_mode == "projection":
                if existing is None:
                    raise OctopError(
                        ErrorCode.ENTITY_REF_INVALID,
                        "projection row has no matching entity",
                    )
                for app_column, prop_key in mapping.items():
                    incoming = str(values.get(app_column) or "").strip()
                    if not incoming:
                        continue
                    prop_spec = spec.properties[prop_key]
                    if not _app_property_matches(
                        prop_spec,
                        incoming,
                        existing.properties.get(prop_key),
                    ):
                        raise OctopError(
                            ErrorCode.ENTITY_READONLY,
                            f"projection property {prop_key!r} is read-only",
                        )
                self._entities.upsert_binding_conn(
                    conn,
                    workspace_id=workspace_id,
                    entity_id=existing.entity_id,
                    app_id=app_id,
                    table_key=table_key,
                    row_id=row_id,
                    binding_kind=BINDING_KIND_RECORD,
                    source_hash=hashlib.sha256(
                        json.dumps(values, ensure_ascii=False).encode("utf-8")
                    ).hexdigest(),
                )
                return
            clean = validate_properties(ontology, entity_type, properties)
            validate_entity_refs(
                spec,
                clean,
                lookup=lambda ref: self._entities.get_conn(conn, workspace_id, ref),
            )
            name = canonical_name(ontology, entity_type, clean)
            if existing is None:
                if self._entities.count_conn(conn, workspace_id) >= MAX_WORKSPACE_ENTITIES:
                    raise quota_error(
                        "workspace_entities",
                        limit=MAX_WORKSPACE_ENTITIES,
                        used=MAX_WORKSPACE_ENTITIES,
                    )
                entity = self._entities.insert_conn(
                    conn,
                    workspace_id=workspace_id,
                    type_key=entity_type,
                    entity_key=entity_key,
                    canonical_name=name,
                    properties=clean,
                    source_kind="app_row",
                    source_ref=f"{app_id}/{table_key}/{row_id}",
                    created_by=None,
                )
            else:
                merged = {**existing.properties, **clean}
                entity = self._entities.update_properties_conn(
                    conn,
                    workspace_id,
                    existing.entity_id,
                    properties=merged,
                    canonical_name=name,
                    expected_version=existing.version,
                )
                if entity is None:
                    raise OctopError(
                        ErrorCode.ENTITY_VERSION_CONFLICT,
                        "the source entity changed during the row write",
                    )
            self._entities.upsert_binding_conn(
                conn,
                workspace_id=workspace_id,
                entity_id=entity.entity_id,
                app_id=app_id,
                table_key=table_key,
                row_id=row_id,
                binding_kind=BINDING_KIND_RECORD,
                source_hash=hashlib.sha256(
                    json.dumps(values, ensure_ascii=False).encode("utf-8")
                ).hexdigest(),
            )

        return hook


__all__ = ["EntityRowWriter"]
