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

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.service import EntityService, OntologyService
from octop.infra.ontology.validator import validate_properties
from octop.infra.workspaces.memory import WorkspaceMemoryService
from octop.infra.workspaces.service import WorkspaceService

PACK_FORMAT = "octop-workspace-pack-v1"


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
        created = 0
        skipped = 0
        would_import = 0
        errors: list[dict[str, Any]] = []
        id_map: dict[tuple[str, str], str] = {}
        if not dry_run:
            for type_key in (ontology_payload or {}).get("definition", {}).get("types", {}):
                rows, _ = self._services.entity_repo.list_entities(
                    self._workspace.workspace_id, type_key=str(type_key), limit=10_000
                )
                id_map.update({(row.type_key, row.entity_key): row.entity_id for row in rows})
        for item in pack.get("entities") or []:
            try:
                type_key = str(item.get("type_key") or "")
                key = str(item.get("entity_key") or "")
                if not type_key or not key:
                    raise OctopError(ErrorCode.SLASH_BAD_ARGS, "entity is missing type/key")
                if dry_run:
                    if ontology_model is not None:
                        validate_properties(
                            ontology_model,
                            type_key,
                            dict(item.get("properties") or {}),
                        )
                    would_import += 1
                    continue
                existing = id_map.get((type_key, key.lower()))
                if existing is None:
                    entity = self._entities.create(
                        actor_user_id=actor_user_id,
                        workspace_id=self._workspace.workspace_id,
                        type_key=type_key,
                        properties=dict(item.get("properties") or {}),
                        aliases=list(item.get("aliases") or []),
                        source_kind="import",
                        source_ref="workspace-pack",
                    )
                    id_map[(type_key, entity["entity_key"])] = entity["entity_id"]
                    created += 1
                else:
                    skipped += 1
            except OctopError as exc:
                errors.append({"item": item, "error": exc.message})
        if not dry_run:
            for link in pack.get("links") or []:
                try:
                    src = link.get("src") or {}
                    dst = link.get("dst") or {}
                    src_id = id_map.get(
                        (str(src.get("type_key") or ""), str(src.get("entity_key") or ""))
                    )
                    dst_id = id_map.get(
                        (str(dst.get("type_key") or ""), str(dst.get("entity_key") or ""))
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
