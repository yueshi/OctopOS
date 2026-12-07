"""Entity Center services: ontology publish + entities, links and bindings."""

from __future__ import annotations

import json
from typing import Any

from octop.infra.apps.pii import redact_text
from octop.infra.db.repos.entities import (
    BINDING_KIND_RECORD,
    ENTITY_STATUS_ACTIVE,
    ENTITY_STATUS_DELETED,
    ENTITY_STATUS_MERGED,
    EntityRepo,
    EntityRow,
    LinkRow,
    new_entity_id,
)
from octop.infra.db.repos.ontology import OntologyRepo, OntologyRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.refs import validate_entity_refs
from octop.infra.ontology.schema import (
    CARDINALITIES,
    Ontology,
    PropertySpec,
    TypeSpec,
    parse_ontology,
)
from octop.infra.ontology.validator import (
    breaking_changes,
    canonical_name,
    normalize_entity_key,
    relation_targets,
    validate_properties,
)
from octop.infra.workspaces.quotas import MAX_WORKSPACE_ENTITIES, quota_error
from octop.infra.workspaces.service import WorkspaceService

MAX_NEIGHBOR_DEPTH = 3
MAX_NEIGHBOR_NODES = 200


def _ontology_invalid(version: int) -> OctopError:
    return OctopError(ErrorCode.ONTOLOGY_NOT_FOUND, f"ontology version {version} not found")


def _pii_visible(prop: PropertySpec | None, role: str) -> bool:
    if prop is None or not (prop.pii or prop.shared_pii):
        return True
    if role in {"owner", "admin"}:
        return True
    return role == "member" and prop.shared_pii


def _mask_pii_value(prop: PropertySpec | None, value: Any, role: str) -> tuple[Any, bool]:
    """Return ``(value, masked)`` for a marked PII value."""
    if _pii_visible(prop, role):
        return value, False
    if role == "viewer":
        return "•••", True
    if isinstance(value, str):
        masked = redact_text(value)
        return (masked if masked != value else "•••"), True
    return "•••", True


class OntologyService:
    def __init__(self, services: Any) -> None:
        self._services = services
        self._repo: OntologyRepo = services.ontology_repo
        self._workspaces = WorkspaceService(services)

    def active_row(self, workspace_id: str) -> OntologyRow:
        row = self._repo.get_active(workspace_id)
        if row is None:
            raise OctopError(ErrorCode.ONTOLOGY_NOT_FOUND, "no active ontology")
        return row

    def active(self, workspace_id: str) -> Ontology:
        row = self.active_row(workspace_id)
        return parse_ontology(
            json.loads(row.schema_json),
            expected_version=row.version,
        )

    def version(self, workspace_id: str, version: int) -> Ontology:
        row = self._repo.get(workspace_id, version)
        if row is None:
            raise _ontology_invalid(version)
        return parse_ontology(json.loads(row.schema_json), expected_version=row.version)

    def list_versions(self, workspace_id: str) -> list[OntologyRow]:
        return self._repo.list_versions(workspace_id)

    def propose(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        ontology_json: dict[str, Any],
    ) -> OntologyRow:
        self._workspaces.require_member(workspace_id, actor_user_id)
        self._workspaces.assert_team(self._workspaces.get(workspace_id))
        version = int(ontology_json.get("version") or 0)
        if version < 1:
            version = self._repo.next_version(workspace_id)
            ontology_json = {**ontology_json, "version": version}
        ontology = parse_ontology(ontology_json, expected_version=version)
        if self._repo.get(workspace_id, version) is not None:
            raise OctopError(
                ErrorCode.ONTOLOGY_VERSION_CONFLICT,
                f"ontology version {version} already exists",
            )
        return self._repo.insert_draft(
            workspace_id=workspace_id,
            version=version,
            schema_json=json.dumps(ontology.to_dict(), ensure_ascii=False),
            created_by=actor_user_id,
        )

    def activate(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        version: int,
        allow_breaking: bool = False,
    ) -> OntologyRow:
        self._workspaces.require_role(workspace_id, actor_user_id, "admin")
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        row = self._repo.get(workspace_id, version)
        if row is None:
            raise _ontology_invalid(version)
        new = parse_ontology(json.loads(row.schema_json), expected_version=version)
        current_row = self._repo.get_active(workspace_id)
        if current_row is not None:
            current = parse_ontology(
                json.loads(current_row.schema_json),
                expected_version=current_row.version,
            )
            changes = breaking_changes(current, new)
            if changes and not allow_breaking:
                raise OctopError(
                    ErrorCode.ONTOLOGY_BREAKING_CHANGE,
                    "; ".join(changes),
                    details={"changes": changes},
                )
        activated = self._repo.activate(workspace_id, version)
        self._audit(
            actor_user_id,
            "ontology.activate",
            workspace_id,
            {"version": version, "allow_breaking": allow_breaking},
        )
        return activated

    def save_and_activate(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        ontology_json: dict[str, Any],
        allow_breaking: bool = False,
    ) -> OntologyRow:
        version = int(ontology_json.get("version") or 0)
        existing = self._repo.get(workspace_id, version) if version > 0 else None
        if existing is not None:
            parsed = parse_ontology(ontology_json, expected_version=existing.version)
            canonical = json.dumps(parsed.to_dict(), ensure_ascii=False)
            if existing.schema_json != canonical:
                raise OctopError(
                    ErrorCode.ONTOLOGY_VERSION_CONFLICT,
                    f"ontology version {version} already exists with different content",
                )
            row = existing
        else:
            row = self.propose(
                actor_user_id=actor_user_id,
                workspace_id=workspace_id,
                ontology_json=ontology_json,
            )
        return self.activate(
            actor_user_id=actor_user_id,
            workspace_id=workspace_id,
            version=row.version,
            allow_breaking=allow_breaking,
        )

    def _audit(self, actor_user_id: int, action: str, target: str, payload: dict[str, Any]) -> None:
        user = self._services.user_repo.get(actor_user_id)
        self._services.audit_repo.write(
            actor=user.username if user is not None else f"user:{actor_user_id}",
            action=action,
            target=target,
            payload=json.dumps(payload, ensure_ascii=False),
        )


class EntityService:
    def __init__(self, services: Any) -> None:
        self._services = services
        self._repo: EntityRepo = services.entity_repo
        self._ontologies = OntologyService(services)
        self._workspaces = WorkspaceService(services)

    # ----- helpers --------------------------------------------------------

    def _role(self, workspace_id: str, actor_user_id: int, *, write: bool) -> str:
        minimum = "member" if write else "viewer"
        member = self._workspaces.require_role(workspace_id, actor_user_id, minimum)
        return member.role if member is not None else "owner"

    def _ontology(self, workspace_id: str) -> Ontology:
        return self._ontologies.active(workspace_id)

    def _resolve(self, workspace_id: str, entity_id: str) -> EntityRow:
        row = self._repo.get(workspace_id, entity_id)
        if row is None:
            raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "entity not found")
        seen: set[str] = set()
        while row.status == ENTITY_STATUS_MERGED and row.merged_into:
            if row.merged_into in seen:
                raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "entity merge cycle")
            seen.add(row.merged_into)
            target = self._repo.get(workspace_id, row.merged_into)
            if target is None:
                raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "merged entity target missing")
            row = target
        if row.status == ENTITY_STATUS_DELETED:
            raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "entity not found")
        return row

    def _write_entity(self, workspace_id: str, entity_id: str) -> EntityRow:
        row = self._repo.get(workspace_id, entity_id)
        if row is None:
            raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "entity not found")
        if row.status == ENTITY_STATUS_MERGED:
            raise OctopError(
                ErrorCode.ENTITY_MERGED,
                f"entity was merged into {row.merged_into}",
                details={"winner": row.merged_into},
            )
        if row.status == ENTITY_STATUS_DELETED:
            raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "entity not found")
        return row

    def _present(self, row: EntityRow, ontology: Ontology, *, role: str) -> dict[str, Any]:
        spec = ontology.types.get(row.type_key)
        properties = dict(row.properties)
        masked = False
        entity_key: Any = row.entity_key
        canonical: Any = row.canonical_name
        if spec is None:
            # The type was removed by a breaking ontology change. Without
            # property markers the server cannot tell which values are PII, so
            # fail closed for roles that may not see raw entity data.
            if role not in {"owner", "admin"}:
                entity_key = "•••"
                canonical = "•••"
                properties = {}
                masked = True
        else:
            key_prop = spec.properties.get(spec.key_property)
            entity_key, key_masked = _mask_pii_value(key_prop, row.entity_key, role)
            masked = masked or key_masked
            display_prop = spec.properties.get(spec.display_property)
            canonical, name_masked = _mask_pii_value(display_prop, row.canonical_name, role)
            masked = masked or name_masked
            for key, prop in spec.properties.items():
                if key not in properties or not (prop.pii or prop.shared_pii):
                    continue
                if role == "viewer":
                    properties.pop(key, None)
                    masked = True
                elif not _pii_visible(prop, role):
                    properties[key], property_masked = _mask_pii_value(prop, properties[key], role)
                    masked = masked or property_masked
        return {
            "entity_id": row.entity_id,
            "workspace_id": row.workspace_id,
            "type_key": row.type_key,
            "entity_key": entity_key,
            "canonical_name": canonical,
            "properties": properties,
            "pii_masked": masked,
            "status": row.status,
            "merged_into": row.merged_into,
            "source_kind": row.source_kind,
            "source_ref": row.source_ref,
            "version": row.version,
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }

    # ----- CRUD -----------------------------------------------------------

    def create(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        type_key: str,
        properties: dict[str, Any],
        source_kind: str = "manual",
        source_ref: str | None = None,
        aliases: list[str] | None = None,
    ) -> dict[str, Any]:
        role = self._role(workspace_id, actor_user_id, write=True)
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        ontology = self._ontology(workspace_id)
        spec = ontology.type(type_key)
        clean = validate_properties(ontology, type_key, properties)
        key = normalize_entity_key(spec, clean[spec.key_property])
        if self._repo.find_active_key(workspace_id, type_key, key) is not None:
            raise OctopError(ErrorCode.ENTITY_KEY_DUPLICATE, "entity key already exists")
        if self._repo.count(workspace_id) >= MAX_WORKSPACE_ENTITIES:
            raise quota_error(
                "workspace_entities",
                limit=MAX_WORKSPACE_ENTITIES,
                used=MAX_WORKSPACE_ENTITIES,
            )
        name = canonical_name(ontology, type_key, clean)
        with self._services.db.transaction() as conn:
            validate_entity_refs(
                spec,
                clean,
                lookup=lambda ref: self._repo.get_conn(conn, workspace_id, ref),
            )
            row = self._repo.insert_conn(
                conn,
                workspace_id=workspace_id,
                type_key=type_key,
                entity_key=key,
                canonical_name=name,
                properties=clean,
                source_kind=source_kind,
                source_ref=source_ref,
                created_by=actor_user_id,
            )
            for alias in aliases or []:
                self._add_alias_conn(conn, workspace_id, spec, row.entity_id, alias)
        self._audit(actor_user_id, "entity.create", row.entity_id, {"type": type_key})
        return self._present(row, ontology, role=role)

    def update(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_id: str,
        properties: dict[str, Any],
        expected_version: int,
    ) -> dict[str, Any]:
        role = self._role(workspace_id, actor_user_id, write=True)
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        ontology = self._ontology(workspace_id)
        row = self._write_entity(workspace_id, entity_id)
        spec = ontology.type(row.type_key)
        if spec.key_property in properties:
            normalized = normalize_entity_key(spec, properties[spec.key_property])
            if normalized != row.entity_key:
                raise OctopError(
                    ErrorCode.ENTITY_KEY_IMMUTABLE,
                    "entity key cannot be changed",
                )
        merged = {**row.properties, **properties}
        clean = validate_properties(ontology, row.type_key, merged)
        name = canonical_name(ontology, row.type_key, clean)
        with self._services.db.transaction() as conn:
            validate_entity_refs(
                spec,
                clean,
                lookup=lambda ref: self._repo.get_conn(conn, workspace_id, ref),
            )
            updated = self._repo.update_properties_conn(
                conn,
                workspace_id,
                entity_id,
                properties=clean,
                canonical_name=name,
                expected_version=expected_version,
            )
        if updated is None:
            raise OctopError(
                ErrorCode.ENTITY_VERSION_CONFLICT,
                "entity version does not match",
            )
        self._audit(actor_user_id, "entity.update", entity_id, {"version": updated.version})
        return self._present(updated, ontology, role=role)

    def get(self, *, actor_user_id: int, workspace_id: str, entity_id: str) -> dict[str, Any]:
        role = self._role(workspace_id, actor_user_id, write=False)
        ontology = self._ontology(workspace_id)
        row = self._resolve(workspace_id, entity_id)
        result = self._present(row, ontology, role=role)
        aliases = [alias.alias for alias in self._repo.list_aliases(workspace_id, row.entity_id)]
        if role == "viewer":
            aliases = []
        elif role == "member":
            masked_aliases = [redact_text(alias) for alias in aliases]
            if masked_aliases != aliases:
                result["pii_masked"] = True
            aliases = masked_aliases
        result["aliases"] = aliases
        result["bindings"] = [
            {
                "app_id": binding.app_id,
                "table_key": binding.table_key,
                "row_id": binding.row_id,
                "column_name": binding.column_name,
                "binding_kind": binding.binding_kind,
            }
            for binding in self._repo.list_bindings(workspace_id, row.entity_id)
        ]
        return result

    def _search_scope(
        self,
        ontology: Ontology,
        role: str,
        type_key: str | None,
        query: str | None,
    ) -> tuple[bool, bool, bool, list[str] | None]:
        """Which stored columns and types a role may match while searching."""
        if role in {"owner", "admin"} or not (query and query.strip()):
            return True, True, True, None
        specs = [ontology.type(type_key)] if type_key is not None else list(ontology.types.values())
        safe_types = [
            spec.key
            for spec in specs
            if _pii_visible(spec.properties.get(spec.key_property), role)
            and _pii_visible(spec.properties.get(spec.display_property), role)
        ]
        if not safe_types:
            return False, False, False, []
        # Property JSON cannot be filtered per key in SQL; low roles only
        # search non-PII key/display fields. Without a type filter, restrict
        # the candidate types so PII keys are never matched either.
        return True, True, False, None if type_key is not None else safe_types

    def search(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        type_key: str | None = None,
        query: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        role = self._role(workspace_id, actor_user_id, write=False)
        ontology = self._ontology(workspace_id)
        search_key, search_name, search_properties, search_types = self._search_scope(
            ontology, role, type_key, query
        )
        rows, has_more = self._repo.list_entities(
            workspace_id,
            type_key=type_key,
            type_keys=search_types,
            query=query,
            search_key=search_key,
            search_name=search_name,
            search_properties=search_properties,
            limit=min(max(limit, 1), 100),
            offset=max(offset, 0),
        )
        return {
            "entities": [self._present(row, ontology, role=role) for row in rows],
            "has_more": has_more,
        }

    def add_alias(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_id: str,
        alias: str,
    ) -> dict[str, Any]:
        self._role(workspace_id, actor_user_id, write=True)
        ontology = self._ontology(workspace_id)
        row = self._write_entity(workspace_id, entity_id)
        spec = ontology.type(row.type_key)
        with self._services.db.transaction() as conn:
            created = self._add_alias_conn(conn, workspace_id, spec, entity_id, alias)
        self._audit(actor_user_id, "entity.alias.add", entity_id, {"alias": alias})
        return {"alias_id": created.alias_id, "alias": created.alias}

    def _add_alias_conn(
        self,
        conn: Any,
        workspace_id: str,
        spec: TypeSpec,
        entity_id: str,
        alias: str,
    ) -> Any:
        text = " ".join(str(alias or "").split())
        if not text:
            raise OctopError(ErrorCode.ENTITY_PROPERTY_INVALID, "alias must not be empty")
        normalized = text.casefold()
        existing = conn.execute(
            "SELECT entity_id FROM entity_aliases WHERE workspace_id = ? AND type_key = ? "
            "AND normalized_alias = ?",
            (workspace_id, spec.key, normalized),
        ).fetchone()
        if existing is not None:
            if str(existing["entity_id"]) == entity_id:
                row = conn.execute(
                    "SELECT * FROM entity_aliases WHERE workspace_id = ? AND type_key = ? "
                    "AND normalized_alias = ?",
                    (workspace_id, spec.key, normalized),
                ).fetchone()
                from octop.infra.db.repos.entities import AliasRow  # noqa: PLC0415

                return AliasRow.from_row(row)
            raise OctopError(
                ErrorCode.ENTITY_KEY_DUPLICATE, "alias already points to another entity"
            )
        return self._repo.insert_alias_conn(
            conn,
            workspace_id=workspace_id,
            type_key=spec.key,
            entity_id=entity_id,
            alias=text,
            normalized_alias=normalized,
        )

    # ----- links ----------------------------------------------------------

    def link(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        relation_key: str,
        src_entity_id: str,
        dst_entity_id: str,
        properties: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self._role(workspace_id, actor_user_id, write=True)
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        ontology = self._ontology(workspace_id)
        src = self._write_entity(workspace_id, src_entity_id)
        dst = self._write_entity(workspace_id, dst_entity_id)
        if src.entity_id == dst.entity_id:
            raise OctopError(ErrorCode.ENTITY_RELATION_INVALID, "self links are not allowed")
        relation_targets(ontology, relation_key, src.type_key, dst.type_key)
        relation = ontology.relation(relation_key)
        if relation.cardinality in {"one_to_one", "one_to_many"}:
            existing = [
                link
                for link in self._repo.list_links(
                    workspace_id, src.entity_id, direction="out", relation_key=relation_key
                )
                if link.status == "active"
            ]
            if existing:
                raise OctopError(
                    ErrorCode.ENTITY_RELATION_CARDINALITY,
                    "source already has an active relation",
                )
        if relation.cardinality in {"one_to_one", "many_to_one"}:
            existing = [
                link
                for link in self._repo.list_links(
                    workspace_id, dst.entity_id, direction="in", relation_key=relation_key
                )
                if link.status == "active"
            ]
            if existing:
                raise OctopError(
                    ErrorCode.ENTITY_RELATION_CARDINALITY,
                    "target already has an active relation",
                )
        if (
            self._repo.find_active_link(workspace_id, relation_key, src.entity_id, dst.entity_id)
            is not None
        ):
            raise OctopError(ErrorCode.ENTITY_RELATION_INVALID, "relation already exists")
        with self._services.db.transaction() as conn:
            link = self._repo.insert_link_conn(
                conn,
                workspace_id=workspace_id,
                relation_key=relation_key,
                src_entity_id=src.entity_id,
                dst_entity_id=dst.entity_id,
                properties=properties or {},
            )
        self._audit(
            actor_user_id,
            "entity.link",
            link.link_id,
            {"relation": relation_key, "src": src.entity_id, "dst": dst.entity_id},
        )
        return self._link_payload(link)

    def unlink(self, *, actor_user_id: int, workspace_id: str, link_id: str) -> None:
        self._role(workspace_id, actor_user_id, write=True)
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        link = self._repo.get_link(workspace_id, link_id)
        if link is None or link.status != "active":
            raise OctopError(ErrorCode.ENTITY_NOT_FOUND, "link not found")
        with self._services.db.transaction() as conn:
            self._repo.delete_link_conn(conn, link_id)
        self._audit(actor_user_id, "entity.unlink", link_id, {})

    def links(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_id: str,
        direction: str = "both",
        relation_key: str | None = None,
    ) -> list[dict[str, Any]]:
        self._role(workspace_id, actor_user_id, write=False)
        return [
            self._link_payload(link)
            for link in self._repo.list_links(
                workspace_id,
                entity_id,
                direction=direction,
                relation_key=relation_key,
            )
        ]

    def neighbors(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_id: str,
        depth: int = 1,
    ) -> dict[str, Any]:
        self._role(workspace_id, actor_user_id, write=False)
        ontology = self._ontology(workspace_id)
        role = self._role(workspace_id, actor_user_id, write=False)
        max_depth = max(1, min(depth, MAX_NEIGHBOR_DEPTH))
        root = self._resolve(workspace_id, entity_id)
        seen = {root.entity_id}
        frontier = [root.entity_id]
        edges: list[dict[str, Any]] = []
        for _ in range(max_depth):
            next_frontier: list[str] = []
            for node in frontier:
                for link in self._repo.list_links(workspace_id, node):
                    edges.append(self._link_payload(link))
                    for endpoint in (link.src_entity_id, link.dst_entity_id):
                        if endpoint not in seen and len(seen) < MAX_NEIGHBOR_NODES:
                            seen.add(endpoint)
                            next_frontier.append(endpoint)
            frontier = next_frontier
            if not frontier:
                break
        nodes: list[dict[str, Any]] = []
        for node_id in seen:
            row = self._repo.get(workspace_id, node_id)
            if row is not None and row.status == ENTITY_STATUS_ACTIVE:
                nodes.append(self._present(row, ontology, role=role))
        deduped_edges = {edge["link_id"]: edge for edge in edges}
        return {"root": root.entity_id, "nodes": nodes, "edges": list(deduped_edges.values())}

    def _link_payload(self, link: LinkRow) -> dict[str, Any]:
        try:
            properties = json.loads(link.properties_json or "{}")
        except (TypeError, ValueError):
            properties = {}
        return {
            "link_id": link.link_id,
            "relation_key": link.relation_key,
            "src_entity_id": link.src_entity_id,
            "dst_entity_id": link.dst_entity_id,
            "properties": properties if isinstance(properties, dict) else {},
            "source_kind": link.source_kind,
            "source_ref": link.source_ref,
            "confidence": link.confidence,
            "status": link.status,
            "created_at": link.created_at,
        }

    # ----- merge / delete -------------------------------------------------

    def merge(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        winner_entity_id: str,
        loser_entity_ids: list[str],
    ) -> dict[str, Any]:
        self._workspaces.require_role(workspace_id, actor_user_id, "admin")
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        winner = self._write_entity(workspace_id, winner_entity_id)
        losers = []
        for loser_id in dict.fromkeys(loser_entity_ids):
            if loser_id == winner_entity_id:
                continue
            loser = self._write_entity(workspace_id, loser_id)
            if loser.type_key != winner.type_key:
                raise OctopError(
                    ErrorCode.ENTITY_RELATION_INVALID,
                    "entities must share a type to merge",
                )
            losers.append(loser)
        if not losers:
            raise OctopError(ErrorCode.ENTITY_REF_INVALID, "no losing entities provided")
        ontology = self._ontology(workspace_id)
        with self._services.db.transaction() as conn:
            for loser in losers:
                for alias in self._repo.list_aliases(workspace_id, loser.entity_id):
                    existing = conn.execute(
                        "SELECT entity_id FROM entity_aliases WHERE workspace_id = ? "
                        "AND type_key = ? AND normalized_alias = ?",
                        (workspace_id, alias.type_key, alias.normalized_alias),
                    ).fetchone()
                    if existing is None:
                        conn.execute(
                            "UPDATE entity_aliases SET entity_id = ? WHERE alias_id = ?",
                            (winner.entity_id, alias.alias_id),
                        )
                    else:
                        self._repo.delete_alias_conn(conn, alias.alias_id)
                # Keep the loser key searchable through the winner.
                existing_key = conn.execute(
                    "SELECT entity_id FROM entity_aliases WHERE workspace_id = ? "
                    "AND type_key = ? AND normalized_alias = ?",
                    (workspace_id, loser.type_key, loser.entity_key),
                ).fetchone()
                if existing_key is None:
                    self._repo.insert_alias_conn(
                        conn,
                        workspace_id=workspace_id,
                        type_key=loser.type_key,
                        entity_id=winner.entity_id,
                        alias=loser.entity_key,
                        normalized_alias=loser.entity_key,
                    )
                self._repo.reassign_bindings_conn(
                    conn, loser=loser.entity_id, winner=winner.entity_id
                )
                for link in self._repo.list_links(workspace_id, loser.entity_id):
                    src = (
                        winner.entity_id
                        if link.src_entity_id == loser.entity_id
                        else link.src_entity_id
                    )
                    dst = (
                        winner.entity_id
                        if link.dst_entity_id == loser.entity_id
                        else link.dst_entity_id
                    )
                    if src == dst:
                        self._repo.delete_link_conn(conn, link.link_id)
                        continue
                    duplicate = conn.execute(
                        "SELECT link_id FROM entity_links WHERE workspace_id = ? AND "
                        "relation_key = ? AND src_entity_id = ? AND dst_entity_id = ? "
                        "AND status = 'active' AND link_id <> ?",
                        (workspace_id, link.relation_key, src, dst, link.link_id),
                    ).fetchone()
                    if duplicate is not None:
                        self._repo.delete_link_conn(conn, link.link_id)
                    else:
                        self._repo.update_link_endpoints_conn(conn, link.link_id, src=src, dst=dst)
                self._repo.set_status_conn(
                    conn,
                    workspace_id,
                    loser.entity_id,
                    status=ENTITY_STATUS_MERGED,
                    merged_into=winner.entity_id,
                )
            # Rewriting loser endpoints can give the winner a second link for a
            # constrained relation; abort the whole merge instead of leaving an
            # ontology-invalid graph that later link calls cannot repair.
            for relation_key, relation in ontology.relations.items():
                if relation.cardinality in {"one_to_one", "one_to_many"}:
                    row = conn.execute(
                        "SELECT COUNT(*) AS n FROM entity_links WHERE workspace_id = ? "
                        "AND relation_key = ? AND src_entity_id = ? "
                        "AND status = 'active'",
                        (workspace_id, relation_key, winner.entity_id),
                    ).fetchone()
                    if int(row["n"] or 0) > 1:
                        raise OctopError(
                            ErrorCode.ENTITY_RELATION_CARDINALITY,
                            "merge would give the winner multiple outgoing relations",
                            details={
                                "relation_key": relation_key,
                                "entity_id": winner.entity_id,
                                "direction": "out",
                            },
                        )
                if relation.cardinality in {"one_to_one", "many_to_one"}:
                    row = conn.execute(
                        "SELECT COUNT(*) AS n FROM entity_links WHERE workspace_id = ? "
                        "AND relation_key = ? AND dst_entity_id = ? "
                        "AND status = 'active'",
                        (workspace_id, relation_key, winner.entity_id),
                    ).fetchone()
                    if int(row["n"] or 0) > 1:
                        raise OctopError(
                            ErrorCode.ENTITY_RELATION_CARDINALITY,
                            "merge would give the winner multiple incoming relations",
                            details={
                                "relation_key": relation_key,
                                "entity_id": winner.entity_id,
                                "direction": "in",
                            },
                        )
        self._audit(
            actor_user_id,
            "entity.merge",
            winner.entity_id,
            {"losers": [loser.entity_id for loser in losers]},
        )
        return self.get(
            actor_user_id=actor_user_id,
            workspace_id=workspace_id,
            entity_id=winner.entity_id,
        )

    def delete(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_id: str,
        force: bool = False,
    ) -> None:
        self._workspaces.require_role(workspace_id, actor_user_id, "admin")
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        entity = self._write_entity(workspace_id, entity_id)
        bindings = self._repo.count_bindings(workspace_id, entity_id)
        links = self._repo.count_active_links(workspace_id, entity_id)
        if (bindings or links) and not force:
            raise OctopError(
                ErrorCode.ENTITY_DELETE_BLOCKED,
                "entity still has bindings or relations",
                details={"bindings": bindings, "links": links},
            )
        with self._services.db.transaction() as conn:
            self._repo.set_status_conn(
                conn, workspace_id, entity.entity_id, status=ENTITY_STATUS_DELETED
            )
        self._audit(
            actor_user_id, "entity.delete", entity_id, {"force": force, "bindings": bindings}
        )

    # ----- binding configuration -----------------------------------------

    def configure_table_binding(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        app_id: str,
        table_key: str,
        entity_type: str | None,
        entity_mode: str,
        key_columns: list[str],
        column_map: dict[str, str],
    ) -> dict[str, Any]:
        """Bind one MiniApp table to an ontology type (owner/admin)."""
        self._workspaces.require_role(workspace_id, actor_user_id, "admin")
        self._workspaces.assert_writable(self._workspaces.get(workspace_id))
        app = self._services.light_app_repo.get(app_id)
        if app is None or str(getattr(app, "workspace_id", "")) != workspace_id:
            raise OctopError(
                ErrorCode.ENTITY_BINDING_INVALID,
                "the app does not belong to this workspace",
            )
        table = self._services.light_app_repo.get_table(app_id, table_key)
        if table is None:
            raise OctopError(ErrorCode.ENTITY_BINDING_INVALID, "table not found")
        if entity_mode == "none" or not entity_type:
            with self._services.db.transaction() as conn:
                self._services.light_app_repo.set_entity_binding_conn(
                    conn,
                    app_id,
                    table_key,
                    entity_type=None,
                    entity_mode="none",
                    entity_key_json="[]",
                    entity_map_json="{}",
                    entity_ontology_version=None,
                )
                existing = self._repo.get_type_source_by_app_conn(
                    conn, workspace_id, app_id, table_key
                )
                if existing is not None:
                    self._repo.delete_type_source_conn(conn, workspace_id, existing.type_key)
            return {"entity_mode": "none"}
        if entity_mode not in {"source", "projection"}:
            raise OctopError(ErrorCode.ENTITY_BINDING_INVALID, "invalid entity_mode")
        ontology = self._ontology(workspace_id)
        spec = ontology.type(entity_type)
        if not key_columns:
            raise OctopError(
                ErrorCode.ENTITY_BINDING_INVALID,
                "key_columns must name at least one app column",
            )
        if any(str(prop) not in spec.properties for prop in column_map.values()):
            raise OctopError(
                ErrorCode.ENTITY_BINDING_INVALID,
                "column_map references an unknown ontology property",
            )
        mapped_key = next(
            (str(column) for column, prop in column_map.items() if str(prop) == spec.key_property),
            None,
        )
        if mapped_key is None:
            if len(key_columns) != 1:
                raise OctopError(
                    ErrorCode.ENTITY_BINDING_INVALID,
                    "column_map must map the ontology key property",
                )
            column_map = {**column_map, str(key_columns[0]): spec.key_property}
        with self._services.db.transaction() as conn:
            existing_source = self._repo.get_type_source_conn(conn, workspace_id, entity_type)
            if entity_mode == "source":
                if existing_source is not None and (
                    existing_source.app_id != app_id or existing_source.table_key != table_key
                ):
                    raise OctopError(
                        ErrorCode.ENTITY_SOURCE_CONFLICT,
                        "another table already owns this entity type",
                    )
                self._repo.upsert_type_source_conn(
                    conn,
                    workspace_id=workspace_id,
                    type_key=entity_type,
                    app_id=app_id,
                    table_key=table_key,
                )
            elif (
                existing_source is not None
                and existing_source.app_id == app_id
                and existing_source.table_key == table_key
            ):
                self._repo.delete_type_source_conn(conn, workspace_id, entity_type)
            self._services.light_app_repo.set_entity_binding_conn(
                conn,
                app_id,
                table_key,
                entity_type=entity_type,
                entity_mode=entity_mode,
                entity_key_json=json.dumps(key_columns, ensure_ascii=False),
                entity_map_json=json.dumps(column_map, ensure_ascii=False),
                entity_ontology_version=ontology.version,
            )
        self._audit(
            actor_user_id,
            "entity.binding.configure",
            f"{app_id}/{table_key}",
            {
                "entity_type": entity_type,
                "entity_mode": entity_mode,
                "key_columns": key_columns,
                "column_map": column_map,
            },
        )
        return {
            "entity_type": entity_type,
            "entity_mode": entity_mode,
            "key_columns": key_columns,
            "column_map": column_map,
            "ontology_version": ontology.version,
        }

    # ----- bindings / app integration helpers ----------------------------

    def bind_record(
        self,
        *,
        actor_user_id: int,
        workspace_id: str,
        entity_id: str,
        app_id: str,
        table_key: str,
        row_id: str,
        column_name: str = "",
        binding_kind: str = BINDING_KIND_RECORD,
    ) -> dict[str, Any]:
        self._role(workspace_id, actor_user_id, write=True)
        self._write_entity(workspace_id, entity_id)
        app = self._services.light_app_repo.get(app_id)
        if app is None or str(getattr(app, "workspace_id", "")) != workspace_id:
            raise OctopError(
                ErrorCode.ENTITY_BINDING_INVALID,
                "the app does not belong to this workspace",
            )
        with self._services.db.transaction() as conn:
            binding = self._repo.upsert_binding_conn(
                conn,
                workspace_id=workspace_id,
                entity_id=entity_id,
                app_id=app_id,
                table_key=table_key,
                row_id=row_id,
                column_name=column_name,
                binding_kind=binding_kind,
            )
        return {
            "binding_id": binding.binding_id,
            "entity_id": binding.entity_id,
            "app_id": binding.app_id,
            "table_key": binding.table_key,
            "row_id": binding.row_id,
            "column_name": binding.column_name,
            "binding_kind": binding.binding_kind,
        }

    def resolve_ref(
        self,
        *,
        workspace_id: str,
        entity_id: str,
        entity_type: str | None = None,
    ) -> EntityRow:
        """Validate an ``entity_ref`` value for a MiniApp write."""
        row = self._write_entity(workspace_id, entity_id)
        if entity_type and row.type_key != entity_type:
            raise OctopError(
                ErrorCode.ENTITY_REF_INVALID,
                f"entity type {row.type_key!r} does not match {entity_type!r}",
            )
        return row

    def data_quality(self, *, actor_user_id: int, workspace_id: str) -> dict[str, Any]:
        role = self._role(workspace_id, actor_user_id, write=False)
        ontology = self._ontology(workspace_id)
        duplicates: list[dict[str, Any]] = []
        orphans: list[dict[str, str]] = []
        shared_pii: list[dict[str, str]] = []
        entity_counts: dict[str, int] = {}
        for type_key, spec in ontology.types.items():
            entity_counts[type_key] = self._repo.count(workspace_id, type_key=type_key)
            for property_key, prop in spec.properties.items():
                if prop.shared_pii:
                    shared_pii.append({"type_key": type_key, "property": property_key})
            rows, _ = self._repo.list_entities(workspace_id, type_key=type_key, limit=10_000)
            display_prop = spec.properties.get(spec.display_property)
            seen: dict[str, list[str]] = {}
            for row in rows:
                label = row.canonical_name.strip().casefold()
                if label:
                    seen.setdefault(label, []).append(row.entity_id)
            for label, ids in seen.items():
                if len(ids) > 1:
                    exposed, _masked = _mask_pii_value(display_prop, label, role)
                    duplicates.append(
                        {
                            "type_key": type_key,
                            "label": exposed,
                            "entity_ids": ids,
                        }
                    )
            orphans.extend(
                {"entity_id": row.entity_id, "type_key": row.type_key}
                for row in self._repo.list_orphan_entities(workspace_id, type_key, limit=100)
            )
        no_source = [
            type_key
            for type_key in ontology.types
            if self._repo.get_type_source(workspace_id, type_key) is None
        ]
        return {
            "entity_counts": entity_counts,
            "duplicates": duplicates,
            "orphans": orphans[:200],
            "dangling_bindings": self._repo.list_dangling_bindings(workspace_id),
            "no_source_types": no_source,
            "shared_pii": shared_pii,
        }

    # ----- audit ----------------------------------------------------------

    def _audit(self, actor_user_id: int, action: str, target: str, payload: dict[str, Any]) -> None:
        user = self._services.user_repo.get(actor_user_id)
        self._services.audit_repo.write(
            actor=user.username if user is not None else f"user:{actor_user_id}",
            action=action,
            target=target,
            payload=json.dumps(payload, ensure_ascii=False),
        )


__all__ = [
    "CARDINALITIES",
    "EntityService",
    "OntologyService",
    "new_entity_id",
]
