"""Workspace Pack: portable ontology + entities + links + memory metadata.

The pack deliberately carries file *manifest* entries, not file bytes; file
content migration stays a separate backend/export concern. Import is
idempotent-ish: entity keys already present are skipped, duplicate links and
memory entries are skipped, and ``dry_run`` performs validation without writes.
"""

from __future__ import annotations

import json
import time
from typing import Any

from octop.infra.db.repos.entities import ENTITY_STATUS_ACTIVE
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.service import EntityService, OntologyService
from octop.infra.ontology.validator import validate_properties
from octop.infra.workspaces.memory import WorkspaceMemoryService
from octop.infra.workspaces.service import WorkspaceService

PACK_FORMAT = "octop-workspace-pack-v1"


def _entity_ref_values(
    ontology_model: Any,
    type_key: str,
    properties: dict[str, Any],
) -> dict[str, tuple[str, str | None]]:
    """Return ``property -> (source_entity_id, expected_type)`` for one entity."""
    if ontology_model is None:
        return {}
    try:
        spec = ontology_model.type(type_key)
    except OctopError:
        return {}
    out: dict[str, tuple[str, str | None]] = {}
    for key, prop in spec.properties.items():
        if prop.type != "entity_ref" or key not in properties:
            continue
        value = str(properties.get(key) or "").strip()
        if value:
            out[key] = (value, prop.entity_type)
    return out


class WorkspacePackService:
    def __init__(self, services: Any, workspace: Any) -> None:
        self._services = services
        self._workspace = workspace
        self._workspaces = WorkspaceService(services)
        self._ontologies = OntologyService(services)
        self._entities = EntityService(services)
        self._memory = WorkspaceMemoryService(services, workspace)

    def export(self, *, actor_user_id: int) -> dict[str, Any]:
        self._workspaces.require_role(self._workspace.workspace_id, actor_user_id, "admin")
        ontology_payload: dict[str, Any] | None = None
        try:
            ontology = self._ontologies.active(self._workspace.workspace_id)
        except OctopError:
            ontology = None
        if ontology is not None:
            ontology_payload = {
                "version": ontology.version,
                "definition": ontology.to_dict(),
            }
        entities: list[dict[str, Any]] = []
        links: list[dict[str, Any]] = []
        seen_links: set[str] = set()
        if ontology is not None:
            for type_key in ontology.types:
                rows, _ = self._services.entity_repo.list_entities(
                    self._workspace.workspace_id, type_key=type_key, limit=10_000
                )
                for row in rows:
                    item = self._entities.get(
                        actor_user_id=actor_user_id,
                        workspace_id=self._workspace.workspace_id,
                        entity_id=row.entity_id,
                    )
                    entities.append(
                        {
                            "entity_id": item["entity_id"],
                            "type_key": item["type_key"],
                            "entity_key": item["entity_key"],
                            "canonical_name": item["canonical_name"],
                            "properties": item["properties"],
                            "aliases": item["aliases"],
                        }
                    )
                    for link in self._services.entity_repo.list_links(
                        self._workspace.workspace_id, row.entity_id
                    ):
                        if link.link_id in seen_links:
                            continue
                        seen_links.add(link.link_id)
                        src = self._services.entity_repo.get(
                            self._workspace.workspace_id, link.src_entity_id
                        )
                        dst = self._services.entity_repo.get(
                            self._workspace.workspace_id, link.dst_entity_id
                        )
                        if src is None or dst is None:
                            continue
                        links.append(
                            {
                                "relation_key": link.relation_key,
                                "src": {"type_key": src.type_key, "entity_key": src.entity_key},
                                "dst": {"type_key": dst.type_key, "entity_key": dst.entity_key},
                                "properties": json.loads(link.properties_json or "{}"),
                            }
                        )
        files = self._services.workspace_file_repo.list_all(self._workspace.workspace_id)
        memory = self._memory.export_entries(actor_user_id=actor_user_id)
        return {
            "format": PACK_FORMAT,
            "exported_at": int(time.time()),
            "workspace": {
                "workspace_id": self._workspace.workspace_id,
                "name": self._workspace.name,
            },
            "ontology": ontology_payload,
            "entities": entities,
            "links": links,
            "memory": memory["entries"],
            "files": [
                {
                    "path": row.path,
                    "kind": row.kind,
                    "size": row.size,
                    "version": row.version,
                    "sha256": row.sha256,
                }
                for row in files
            ],
        }

    def import_pack(
        self,
        *,
        actor_user_id: int,
        pack: dict[str, Any],
        dry_run: bool = True,
    ) -> dict[str, Any]:
        self._workspaces.require_role(self._workspace.workspace_id, actor_user_id, "admin")
        if not dry_run:
            self._workspaces.assert_writable(self._workspaces.get(self._workspace.workspace_id))
        if not isinstance(pack, dict) or pack.get("format") != PACK_FORMAT:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "unsupported workspace pack")
        ontology_payload = pack.get("ontology")
        ontology_model = None
        if ontology_payload is not None:
            from octop.infra.ontology.schema import parse_ontology  # noqa: PLC0415

            definition = dict(ontology_payload.get("definition") or {})
            ontology_model = parse_ontology(definition)
            if not dry_run:
                proposed = self._ontologies.propose(
                    actor_user_id=actor_user_id,
                    workspace_id=self._workspace.workspace_id,
                    ontology_json={
                        **definition,
                        "version": self._services.ontology_repo.next_version(
                            self._workspace.workspace_id
                        ),
                    },
                )
                self._ontologies.activate(
                    actor_user_id=actor_user_id,
                    workspace_id=self._workspace.workspace_id,
                    version=proposed.version,
                )
        if ontology_model is None:
            try:
                ontology_model = self._ontologies.active(self._workspace.workspace_id)
            except OctopError:
                ontology_model = None
        created = 0
        skipped = 0
        would_import = 0
        errors: list[dict[str, Any]] = []
        id_map: dict[tuple[str, str], str] = {}
        type_keys = set((ontology_payload or {}).get("definition", {}).get("types", {}))
        type_keys.update(
            str(item.get("type_key") or "")
            for item in pack.get("entities") or []
            if isinstance(item, dict)
        )
        type_keys.discard("")
        for type_key in type_keys:
            rows, _ = self._services.entity_repo.list_entities(
                self._workspace.workspace_id, type_key=str(type_key), limit=10_000
            )
            id_map.update({(row.type_key, row.entity_key.lower()): row.entity_id for row in rows})
        entries: list[tuple[dict[str, Any], str, str]] = []
        source_index: dict[str, tuple[str, str]] = {}
        for item in pack.get("entities") or []:
            if not isinstance(item, dict):
                errors.append({"item": item, "error": "entity must be an object"})
                continue
            type_key = str(item.get("type_key") or "")
            key = str(item.get("entity_key") or "")
            if not type_key or not key:
                errors.append({"item": item, "error": "entity is missing type/key"})
                continue
            entries.append((item, type_key, key))
            source_id = str(item.get("entity_id") or "")
            if source_id:
                source_index.setdefault(source_id, (type_key, key))

        if dry_run:
            for item, type_key, _key in entries:
                try:
                    properties = dict(item.get("properties") or {})
                    if ontology_model is not None:
                        validate_properties(
                            ontology_model,
                            type_key,
                            properties,
                        )
                    for _prop, (ref, expected_type) in _entity_ref_values(
                        ontology_model, type_key, properties
                    ).items():
                        if ref in source_index:
                            if expected_type and source_index[ref][0] != expected_type:
                                raise OctopError(
                                    ErrorCode.ENTITY_REF_INVALID,
                                    f"entity_ref {ref!r} expects type {expected_type!r}",
                                )
                            continue
                        target = self._services.entity_repo.get(self._workspace.workspace_id, ref)
                        if (
                            target is None
                            or target.status != ENTITY_STATUS_ACTIVE
                            or (expected_type and target.type_key != expected_type)
                        ):
                            raise OctopError(
                                ErrorCode.ENTITY_REF_INVALID,
                                f"entity_ref {ref!r} cannot be resolved",
                            )
                    would_import += 1
                except OctopError as exc:
                    errors.append({"item": item, "error": exc.message})
        else:
            resolved_source: dict[str, str] = {}
            pending: list[tuple[dict[str, Any], str, str]] = []
            for item, type_key, key in entries:
                existing = id_map.get((type_key, key.lower()))
                if existing is not None:
                    skipped += 1
                    source_id = str(item.get("entity_id") or "")
                    if source_id:
                        resolved_source[source_id] = existing
                else:
                    pending.append((item, type_key, key))

            pending_by_source: dict[str, int] = {}
            for index, (item, _type_key, _key) in enumerate(pending):
                source_id = str(item.get("entity_id") or "")
                if source_id:
                    pending_by_source.setdefault(source_id, index)
            deps: dict[int, set[int]] = {}
            for index, (item, type_key, _key) in enumerate(pending):
                properties = dict(item.get("properties") or {})
                required = {
                    pending_by_source[ref]
                    for ref, _expected in _entity_ref_values(
                        ontology_model, type_key, properties
                    ).values()
                    if ref in pending_by_source and ref not in resolved_source
                }
                deps[index] = required
            ready = [index for index, required in deps.items() if not required]
            order: list[int] = []
            while ready:
                index = ready.pop()
                order.append(index)
                for other, required in deps.items():
                    if index in required:
                        required.remove(index)
                        if not required:
                            ready.append(other)
            remaining = {index for index, required in deps.items() if required}
            for index in sorted(remaining):
                errors.append(
                    {
                        "item": pending[index][0],
                        "error": "cyclic entity_ref dependency prevents import",
                    }
                )

            for index in order:
                item, type_key, key = pending[index]
                try:
                    properties = dict(item.get("properties") or {})
                    mapped = dict(properties)
                    for prop, (ref, expected_type) in _entity_ref_values(
                        ontology_model, type_key, properties
                    ).items():
                        if ref in resolved_source:
                            mapped[prop] = resolved_source[ref]
                        elif ref in source_index:
                            raise OctopError(
                                ErrorCode.ENTITY_REF_INVALID,
                                f"entity_ref {ref!r} was not imported",
                            )
                        else:
                            target = self._services.entity_repo.get(
                                self._workspace.workspace_id, ref
                            )
                            if (
                                target is None
                                or target.status != ENTITY_STATUS_ACTIVE
                                or (expected_type and target.type_key != expected_type)
                            ):
                                raise OctopError(
                                    ErrorCode.ENTITY_REF_INVALID,
                                    f"entity_ref {ref!r} cannot be resolved",
                                )
                            mapped[prop] = ref
                    entity = self._entities.create(
                        actor_user_id=actor_user_id,
                        workspace_id=self._workspace.workspace_id,
                        type_key=type_key,
                        properties=mapped,
                        aliases=list(item.get("aliases") or []),
                        source_kind="import",
                        source_ref="workspace-pack",
                    )
                    id_map[(type_key, entity["entity_key"].lower())] = entity["entity_id"]
                    source_id = str(item.get("entity_id") or "")
                    if source_id:
                        resolved_source[source_id] = entity["entity_id"]
                    created += 1
                except OctopError as exc:
                    errors.append({"item": item, "error": exc.message})
        if not dry_run:
            for link in pack.get("links") or []:
                try:
                    src = link.get("src") or {}
                    dst = link.get("dst") or {}
                    src_id = id_map.get(
                        (
                            str(src.get("type_key") or ""),
                            str(src.get("entity_key") or "").lower(),
                        )
                    )
                    dst_id = id_map.get(
                        (
                            str(dst.get("type_key") or ""),
                            str(dst.get("entity_key") or "").lower(),
                        )
                    )
                    if not src_id or not dst_id:
                        raise OctopError(
                            ErrorCode.ENTITY_REF_INVALID,
                            "link endpoint was not imported",
                        )
                    self._entities.link(
                        actor_user_id=actor_user_id,
                        workspace_id=self._workspace.workspace_id,
                        relation_key=str(link.get("relation_key") or ""),
                        src_entity_id=src_id,
                        dst_entity_id=dst_id,
                        properties=dict(link.get("properties") or {}),
                    )
                except OctopError as exc:
                    if exc.code is not ErrorCode.ENTITY_RELATION_INVALID:
                        errors.append({"link": link, "error": exc.message})
        if not dry_run:
            for item in pack.get("memory") or []:
                try:
                    self._memory.add(
                        actor_user_id=actor_user_id,
                        content=str(item.get("content") or ""),
                        summary=str(item.get("summary") or ""),
                        pii=bool(item.get("pii")),
                        source_kind="import",
                    )
                except OctopError as exc:
                    errors.append({"memory": item, "error": exc.message})
        return {
            "format": PACK_FORMAT,
            "dry_run": dry_run,
            "entities_created": created,
            "entities_would_import": would_import,
            "skipped": skipped,
            "errors": errors,
            "files_manifest": len(pack.get("files") or []),
            "note": "file bytes are not imported by this pack",
        }


__all__ = ["PACK_FORMAT", "WorkspacePackService"]
