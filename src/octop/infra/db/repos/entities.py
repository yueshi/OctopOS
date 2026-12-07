"""Entity Center storage: entities, aliases, links, bindings and sources."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_ulid

ENTITY_STATUS_ACTIVE = "active"
ENTITY_STATUS_MERGED = "merged"
ENTITY_STATUS_DELETED = "deleted"

LINK_STATUS_ACTIVE = "active"
LINK_STATUS_DELETED = "deleted"

BINDING_KIND_RECORD = "record"
BINDING_KIND_REFERENCE = "reference"


def new_entity_id() -> str:
    return f"ent_{new_ulid()}"


def new_alias_id() -> str:
    return f"ealias_{new_ulid()}"


def new_link_id() -> str:
    return f"elink_{new_ulid()}"


def new_binding_id() -> str:
    return f"ebind_{new_ulid()}"


def new_source_id() -> str:
    return f"esrc_{new_ulid()}"


@dataclass(frozen=True)
class EntityRow:
    pk: int
    entity_id: str
    workspace_id: str
    type_key: str
    entity_key: str
    canonical_name: str
    properties_json: str
    status: str
    merged_into: str | None
    source_kind: str
    source_ref: str | None
    version: int
    created_by: int | None
    created_at: int
    updated_at: int

    @property
    def properties(self) -> dict[str, Any]:
        try:
            parsed = json.loads(self.properties_json or "{}")
        except (TypeError, ValueError):
            return {}
        return parsed if isinstance(parsed, dict) else {}

    @classmethod
    def from_row(cls, r: DbRow) -> EntityRow:
        return cls(
            pk=int(r["id"]),
            entity_id=str(r["entity_id"]),
            workspace_id=str(r["workspace_id"]),
            type_key=str(r["type_key"]),
            entity_key=str(r["entity_key"]),
            canonical_name=str(r["canonical_name"] or ""),
            properties_json=str(r["properties_json"] or "{}"),
            status=str(r["status"] or ENTITY_STATUS_ACTIVE),
            merged_into=str(r["merged_into"]) if r["merged_into"] is not None else None,
            source_kind=str(r["source_kind"] or "manual"),
            source_ref=str(r["source_ref"]) if r["source_ref"] is not None else None,
            version=int(r["version"] or 1),
            created_by=int(r["created_by"]) if r["created_by"] is not None else None,
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


@dataclass(frozen=True)
class AliasRow:
    pk: int
    alias_id: str
    workspace_id: str
    type_key: str
    entity_id: str
    alias: str
    normalized_alias: str
    source_kind: str
    source_ref: str | None
    created_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> AliasRow:
        return cls(
            pk=int(r["id"]),
            alias_id=str(r["alias_id"]),
            workspace_id=str(r["workspace_id"]),
            type_key=str(r["type_key"]),
            entity_id=str(r["entity_id"]),
            alias=str(r["alias"]),
            normalized_alias=str(r["normalized_alias"]),
            source_kind=str(r["source_kind"] or "manual"),
            source_ref=str(r["source_ref"]) if r["source_ref"] is not None else None,
            created_at=int(r["created_at"]),
        )


@dataclass(frozen=True)
class LinkRow:
    pk: int
    link_id: str
    workspace_id: str
    relation_key: str
    src_entity_id: str
    dst_entity_id: str
    properties_json: str
    source_kind: str
    source_ref: str | None
    confidence: float
    status: str
    valid_from: int | None
    valid_to: int | None
    created_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> LinkRow:
        return cls(
            pk=int(r["id"]),
            link_id=str(r["link_id"]),
            workspace_id=str(r["workspace_id"]),
            relation_key=str(r["relation_key"]),
            src_entity_id=str(r["src_entity_id"]),
            dst_entity_id=str(r["dst_entity_id"]),
            properties_json=str(r["properties_json"] or "{}"),
            source_kind=str(r["source_kind"] or "manual"),
            source_ref=str(r["source_ref"]) if r["source_ref"] is not None else None,
            confidence=float(r["confidence"] or 1.0),
            status=str(r["status"] or LINK_STATUS_ACTIVE),
            valid_from=int(r["valid_from"]) if r["valid_from"] is not None else None,
            valid_to=int(r["valid_to"]) if r["valid_to"] is not None else None,
            created_at=int(r["created_at"]),
        )


@dataclass(frozen=True)
class BindingRow:
    pk: int
    binding_id: str
    workspace_id: str
    entity_id: str
    app_id: str
    table_key: str
    row_id: str
    column_name: str
    binding_kind: str
    source_hash: str | None
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> BindingRow:
        return cls(
            pk=int(r["id"]),
            binding_id=str(r["binding_id"]),
            workspace_id=str(r["workspace_id"]),
            entity_id=str(r["entity_id"]),
            app_id=str(r["app_id"]),
            table_key=str(r["table_key"]),
            row_id=str(r["row_id"]),
            column_name=str(r["column_name"] or ""),
            binding_kind=str(r["binding_kind"] or BINDING_KIND_RECORD),
            source_hash=str(r["source_hash"]) if r["source_hash"] is not None else None,
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


@dataclass(frozen=True)
class TypeSourceRow:
    pk: int
    source_id: str
    workspace_id: str
    type_key: str
    app_id: str
    table_key: str
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> TypeSourceRow:
        return cls(
            pk=int(r["id"]),
            source_id=str(r["source_id"]),
            workspace_id=str(r["workspace_id"]),
            type_key=str(r["type_key"]),
            app_id=str(r["app_id"]),
            table_key=str(r["table_key"]),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


class EntityRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    # ----- entities -------------------------------------------------------

    def get(self, workspace_id: str, entity_id: str) -> EntityRow | None:
        with self._db.connect() as conn:
            return self.get_conn(conn, workspace_id, entity_id)

    def get_conn(self, conn: Any, workspace_id: str, entity_id: str) -> EntityRow | None:
        row = conn.execute(
            "SELECT * FROM entities WHERE workspace_id = ? AND entity_id = ?",
            (workspace_id, entity_id),
        ).fetchone()
        return EntityRow.from_row(row) if row else None

    def find_active_key_conn(
        self, conn: Any, workspace_id: str, type_key: str, entity_key: str
    ) -> EntityRow | None:
        row = conn.execute(
            "SELECT * FROM entities WHERE workspace_id = ? AND type_key = ? "
            "AND entity_key = ? AND status = ?",
            (workspace_id, type_key, entity_key, ENTITY_STATUS_ACTIVE),
        ).fetchone()
        return EntityRow.from_row(row) if row else None

    def find_active_key(
        self, workspace_id: str, type_key: str, entity_key: str
    ) -> EntityRow | None:
        with self._db.connect() as conn:
            return self.find_active_key_conn(conn, workspace_id, type_key, entity_key)

    def find_by_key_any_status(
        self, workspace_id: str, type_key: str, entity_key: str
    ) -> EntityRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM entities WHERE workspace_id = ? AND type_key = ? "
                "AND entity_key = ? ORDER BY id DESC LIMIT 1",
                (workspace_id, type_key, entity_key),
            ).fetchone()
        return EntityRow.from_row(row) if row else None

    def count_conn(
        self,
        conn: Any,
        workspace_id: str,
        *,
        status: str = ENTITY_STATUS_ACTIVE,
        type_key: str | None = None,
    ) -> int:
        sql = "SELECT COUNT(*) FROM entities WHERE workspace_id = ? AND status = ?"
        params: list[object] = [workspace_id, status]
        if type_key is not None:
            sql += " AND type_key = ?"
            params.append(type_key)
        row = conn.execute(sql, params).fetchone()
        return int(row[0])

    def count(
        self,
        workspace_id: str,
        *,
        status: str = ENTITY_STATUS_ACTIVE,
        type_key: str | None = None,
    ) -> int:
        with self._db.connect() as conn:
            return self.count_conn(conn, workspace_id, status=status, type_key=type_key)

    def list_orphan_entities(
        self, workspace_id: str, type_key: str, *, limit: int = 100
    ) -> list[EntityRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT e.* FROM entities e WHERE e.workspace_id = ? AND e.type_key = ? "
                "AND e.status = ? AND NOT EXISTS ("
                "SELECT 1 FROM entity_bindings b WHERE b.entity_id = e.entity_id"
                ") AND NOT EXISTS ("
                "SELECT 1 FROM entity_links l WHERE l.status = 'active' "
                "AND (l.src_entity_id = e.entity_id OR l.dst_entity_id = e.entity_id)"
                ") ORDER BY e.id LIMIT ?",
                (workspace_id, type_key, ENTITY_STATUS_ACTIVE, limit),
            ).fetchall()
        return map_rows(rows, EntityRow)

    def list_dangling_bindings(
        self, workspace_id: str, *, limit: int = 100
    ) -> list[dict[str, Any]]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT b.*, e.status AS entity_status, e.entity_id AS joined_entity, "
                "r.row_id AS joined_row FROM entity_bindings b "
                "LEFT JOIN entities e ON e.entity_id = b.entity_id "
                "AND e.workspace_id = b.workspace_id "
                "LEFT JOIN light_app_rows r ON r.app_id = b.app_id "
                "AND r.table_key = b.table_key AND r.row_id = b.row_id "
                "WHERE b.workspace_id = ? AND (e.entity_id IS NULL "
                "OR e.status <> ? OR r.row_id IS NULL) LIMIT ?",
                (workspace_id, ENTITY_STATUS_ACTIVE, limit),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for row in rows:
            reason = "missing_entity"
            if row["joined_entity"] is not None and row["entity_status"] != ENTITY_STATUS_ACTIVE:
                reason = "inactive_entity"
            elif row["joined_row"] is None:
                reason = "missing_app_row"
            out.append(
                {
                    "binding_id": str(row["binding_id"]),
                    "entity_id": str(row["entity_id"]),
                    "app_id": str(row["app_id"]),
                    "table_key": str(row["table_key"]),
                    "row_id": str(row["row_id"]),
                    "reason": reason,
                }
            )
        return out

    def list_entities(
        self,
        workspace_id: str,
        *,
        type_key: str | None = None,
        type_keys: list[str] | None = None,
        query: str | None = None,
        search_key: bool = True,
        search_name: bool = True,
        search_properties: bool = True,
        status: str = ENTITY_STATUS_ACTIVE,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[EntityRow], bool]:
        sql = "SELECT * FROM entities WHERE workspace_id = ? AND status = ?"
        params: list[object] = [workspace_id, status]
        if type_key:
            sql += " AND type_key = ?"
            params.append(type_key)
        if type_keys is not None:
            if not type_keys:
                return [], False
            placeholders = ", ".join("?" for _ in type_keys)
            sql += f" AND type_key IN ({placeholders})"
            params.extend(type_keys)
        if query and query.strip():
            like = f"%{query.strip()}%"
            clauses: list[str] = []
            if search_name:
                clauses.append("canonical_name LIKE ?")
            if search_key:
                clauses.append("entity_key LIKE ?")
            if search_properties:
                clauses.append("properties_json LIKE ?")
            if not clauses:
                return [], False
            sql += f" AND ({' OR '.join(clauses)})"
            params.extend([like] * len(clauses))
        sql += " ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?"
        params.extend([limit + 1, max(offset, 0)])
        with self._db.connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        has_more = len(rows) > limit
        return map_rows(rows[:limit], EntityRow), has_more

    def insert_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        type_key: str,
        entity_key: str,
        canonical_name: str,
        properties: dict[str, Any],
        source_kind: str,
        source_ref: str | None,
        created_by: int | None,
        entity_id: str | None = None,
    ) -> EntityRow:
        eid = entity_id or new_entity_id()
        stamp = now_ts()
        conn.execute(
            "INSERT INTO entities("
            "entity_id, workspace_id, type_key, entity_key, canonical_name, "
            "properties_json, status, source_kind, source_ref, version, "
            "created_by, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
            (
                eid,
                workspace_id,
                type_key,
                entity_key,
                canonical_name,
                json.dumps(properties, ensure_ascii=False),
                ENTITY_STATUS_ACTIVE,
                source_kind,
                source_ref,
                created_by,
                stamp,
                stamp,
            ),
        )
        row = self.get_conn(conn, workspace_id, eid)
        if row is None:
            raise RuntimeError(f"entity insert failed: {eid}")
        return row

    def update_properties_conn(
        self,
        conn: Any,
        workspace_id: str,
        entity_id: str,
        *,
        properties: dict[str, Any],
        canonical_name: str,
        expected_version: int,
    ) -> EntityRow | None:
        stamp = now_ts()
        cursor = conn.execute(
            "UPDATE entities SET properties_json = ?, canonical_name = ?, "
            "version = version + 1, updated_at = ? "
            "WHERE workspace_id = ? AND entity_id = ? AND status = ? AND version = ?",
            (
                json.dumps(properties, ensure_ascii=False),
                canonical_name,
                stamp,
                workspace_id,
                entity_id,
                ENTITY_STATUS_ACTIVE,
                expected_version,
            ),
        )
        if int(cursor.rowcount or 0) == 0:
            return None
        return self.get_conn(conn, workspace_id, entity_id)

    def set_status_conn(
        self,
        conn: Any,
        workspace_id: str,
        entity_id: str,
        *,
        status: str,
        merged_into: str | None = None,
    ) -> None:
        conn.execute(
            "UPDATE entities SET status = ?, merged_into = ?, version = version + 1, "
            "updated_at = ? WHERE workspace_id = ? AND entity_id = ?",
            (status, merged_into, now_ts(), workspace_id, entity_id),
        )

    # ----- aliases --------------------------------------------------------

    def find_alias(
        self, workspace_id: str, type_key: str, normalized_alias: str
    ) -> tuple[AliasRow, EntityRow] | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM entity_aliases WHERE workspace_id = ? AND type_key = ? "
                "AND normalized_alias = ?",
                (workspace_id, type_key, normalized_alias),
            ).fetchone()
            if row is None:
                return None
            alias = AliasRow.from_row(row)
            entity = self.get_conn(conn, workspace_id, alias.entity_id)
        return (alias, entity) if entity is not None else None

    def list_aliases(self, workspace_id: str, entity_id: str) -> list[AliasRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM entity_aliases WHERE workspace_id = ? AND entity_id = ? "
                "ORDER BY id ASC",
                (workspace_id, entity_id),
            ).fetchall()
        return map_rows(rows, AliasRow)

    def insert_alias_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        type_key: str,
        entity_id: str,
        alias: str,
        normalized_alias: str,
        source_kind: str = "manual",
        source_ref: str | None = None,
    ) -> AliasRow:
        aid = new_alias_id()
        conn.execute(
            "INSERT INTO entity_aliases("
            "alias_id, workspace_id, type_key, entity_id, alias, normalized_alias, "
            "source_kind, source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                aid,
                workspace_id,
                type_key,
                entity_id,
                alias,
                normalized_alias,
                source_kind,
                source_ref,
                now_ts(),
            ),
        )
        row = conn.execute("SELECT * FROM entity_aliases WHERE alias_id = ?", (aid,)).fetchone()
        if row is None:
            raise RuntimeError(f"alias insert failed: {aid}")
        return AliasRow.from_row(row)

    def delete_alias_conn(self, conn: Any, alias_id: str) -> None:
        conn.execute("DELETE FROM entity_aliases WHERE alias_id = ?", (alias_id,))

    # ----- links ----------------------------------------------------------

    def get_link(self, workspace_id: str, link_id: str) -> LinkRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM entity_links WHERE workspace_id = ? AND link_id = ?",
                (workspace_id, link_id),
            ).fetchone()
        return LinkRow.from_row(row) if row else None

    def find_active_link(
        self,
        workspace_id: str,
        relation_key: str,
        src_entity_id: str,
        dst_entity_id: str,
    ) -> LinkRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM entity_links WHERE workspace_id = ? AND relation_key = ? "
                "AND src_entity_id = ? AND dst_entity_id = ? AND status = ?",
                (
                    workspace_id,
                    relation_key,
                    src_entity_id,
                    dst_entity_id,
                    LINK_STATUS_ACTIVE,
                ),
            ).fetchone()
        return LinkRow.from_row(row) if row else None

    def list_links(
        self,
        workspace_id: str,
        entity_id: str,
        *,
        direction: str = "both",
        relation_key: str | None = None,
        limit: int = 100,
    ) -> list[LinkRow]:
        clauses = ["workspace_id = ?", "status = ?"]
        params: list[object] = [workspace_id, LINK_STATUS_ACTIVE]
        if direction == "out":
            clauses.append("src_entity_id = ?")
            params.append(entity_id)
        elif direction == "in":
            clauses.append("dst_entity_id = ?")
            params.append(entity_id)
        else:
            clauses.append("(src_entity_id = ? OR dst_entity_id = ?)")
            params.extend([entity_id, entity_id])
        if relation_key:
            clauses.append("relation_key = ?")
            params.append(relation_key)
        params.append(limit)
        with self._db.connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM entity_links WHERE {' AND '.join(clauses)} "
                "ORDER BY created_at DESC, id DESC LIMIT ?",
                params,
            ).fetchall()
        return map_rows(rows, LinkRow)

    def insert_link_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        relation_key: str,
        src_entity_id: str,
        dst_entity_id: str,
        source_kind: str = "manual",
        source_ref: str | None = None,
        properties: dict[str, Any] | None = None,
        confidence: float = 1.0,
    ) -> LinkRow:
        lid = new_link_id()
        conn.execute(
            "INSERT INTO entity_links("
            "link_id, workspace_id, relation_key, src_entity_id, dst_entity_id, "
            "properties_json, source_kind, source_ref, confidence, status, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                lid,
                workspace_id,
                relation_key,
                src_entity_id,
                dst_entity_id,
                json.dumps(properties or {}, ensure_ascii=False),
                source_kind,
                source_ref,
                confidence,
                LINK_STATUS_ACTIVE,
                now_ts(),
            ),
        )
        row = conn.execute("SELECT * FROM entity_links WHERE link_id = ?", (lid,)).fetchone()
        if row is None:
            raise RuntimeError(f"link insert failed: {lid}")
        return LinkRow.from_row(row)

    def delete_link_conn(self, conn: Any, link_id: str) -> None:
        conn.execute(
            "UPDATE entity_links SET status = ? WHERE link_id = ?",
            (LINK_STATUS_DELETED, link_id),
        )

    def update_link_endpoints_conn(self, conn: Any, link_id: str, *, src: str, dst: str) -> None:
        conn.execute(
            "UPDATE entity_links SET src_entity_id = ?, dst_entity_id = ? WHERE link_id = ?",
            (src, dst, link_id),
        )

    def count_active_links(self, workspace_id: str, entity_id: str) -> int:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM entity_links WHERE workspace_id = ? AND status = ? "
                "AND (src_entity_id = ? OR dst_entity_id = ?)",
                (workspace_id, LINK_STATUS_ACTIVE, entity_id, entity_id),
            ).fetchone()
        return int(row[0])

    # ----- bindings -------------------------------------------------------

    def upsert_binding_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        entity_id: str,
        app_id: str,
        table_key: str,
        row_id: str,
        column_name: str = "",
        binding_kind: str = BINDING_KIND_RECORD,
        source_hash: str | None = None,
    ) -> BindingRow:
        stamp = now_ts()
        existing = conn.execute(
            "SELECT * FROM entity_bindings WHERE app_id = ? AND table_key = ? "
            "AND row_id = ? AND column_name = ? AND binding_kind = ?",
            (app_id, table_key, row_id, column_name, binding_kind),
        ).fetchone()
        if existing is not None:
            conn.execute(
                "UPDATE entity_bindings SET entity_id = ?, workspace_id = ?, "
                "source_hash = ?, updated_at = ? WHERE id = ?",
                (entity_id, workspace_id, source_hash, stamp, int(existing["id"])),
            )
            updated = conn.execute(
                "SELECT * FROM entity_bindings WHERE id = ?", (int(existing["id"]),)
            ).fetchone()
        else:
            bid = new_binding_id()
            conn.execute(
                "INSERT INTO entity_bindings("
                "binding_id, workspace_id, entity_id, app_id, table_key, row_id, "
                "column_name, binding_kind, source_hash, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    bid,
                    workspace_id,
                    entity_id,
                    app_id,
                    table_key,
                    row_id,
                    column_name,
                    binding_kind,
                    source_hash,
                    stamp,
                    stamp,
                ),
            )
            updated = conn.execute(
                "SELECT * FROM entity_bindings WHERE binding_id = ?", (bid,)
            ).fetchone()
        if updated is None:
            raise RuntimeError("binding upsert failed")
        return BindingRow.from_row(updated)

    def list_bindings(self, workspace_id: str, entity_id: str) -> list[BindingRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM entity_bindings WHERE workspace_id = ? AND entity_id = ? "
                "ORDER BY id ASC",
                (workspace_id, entity_id),
            ).fetchall()
        return map_rows(rows, BindingRow)

    def list_bindings_for_row(self, app_id: str, table_key: str, row_id: str) -> list[BindingRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM entity_bindings WHERE app_id = ? AND table_key = ? "
                "AND row_id = ? ORDER BY id ASC",
                (app_id, table_key, row_id),
            ).fetchall()
        return map_rows(rows, BindingRow)

    def delete_bindings_for_row_conn(
        self, conn: Any, *, app_id: str, table_key: str, row_id: str
    ) -> None:
        conn.execute(
            "DELETE FROM entity_bindings WHERE app_id = ? AND table_key = ? AND row_id = ?",
            (app_id, table_key, row_id),
        )

    def count_bindings(self, workspace_id: str, entity_id: str) -> int:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM entity_bindings WHERE workspace_id = ? AND entity_id = ?",
                (workspace_id, entity_id),
            ).fetchone()
        return int(row[0])

    def reassign_bindings_conn(self, conn: Any, *, loser: str, winner: str) -> None:
        conn.execute(
            "UPDATE entity_bindings SET entity_id = ?, updated_at = ? WHERE entity_id = ?",
            (winner, now_ts(), loser),
        )

    # ----- type sources ---------------------------------------------------

    def get_type_source(self, workspace_id: str, type_key: str) -> TypeSourceRow | None:
        with self._db.connect() as conn:
            return self.get_type_source_conn(conn, workspace_id, type_key)

    def get_type_source_conn(
        self, conn: Any, workspace_id: str, type_key: str
    ) -> TypeSourceRow | None:
        row = conn.execute(
            "SELECT * FROM entity_type_sources WHERE workspace_id = ? AND type_key = ?",
            (workspace_id, type_key),
        ).fetchone()
        return TypeSourceRow.from_row(row) if row else None

    def get_type_source_by_app(
        self, workspace_id: str, app_id: str, table_key: str
    ) -> TypeSourceRow | None:
        with self._db.connect() as conn:
            return self.get_type_source_by_app_conn(conn, workspace_id, app_id, table_key)

    def get_type_source_by_app_conn(
        self,
        conn: Any,
        workspace_id: str,
        app_id: str,
        table_key: str,
    ) -> TypeSourceRow | None:
        row = conn.execute(
            "SELECT * FROM entity_type_sources WHERE workspace_id = ? AND app_id = ? "
            "AND table_key = ?",
            (workspace_id, app_id, table_key),
        ).fetchone()
        return TypeSourceRow.from_row(row) if row else None

    def upsert_type_source_conn(
        self,
        conn: Any,
        *,
        workspace_id: str,
        type_key: str,
        app_id: str,
        table_key: str,
    ) -> TypeSourceRow:
        stamp = now_ts()
        existing = conn.execute(
            "SELECT * FROM entity_type_sources WHERE workspace_id = ? AND type_key = ?",
            (workspace_id, type_key),
        ).fetchone()
        if existing is None:
            sid = new_source_id()
            conn.execute(
                "INSERT INTO entity_type_sources("
                "source_id, workspace_id, type_key, app_id, table_key, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (sid, workspace_id, type_key, app_id, table_key, stamp, stamp),
            )
            row = conn.execute(
                "SELECT * FROM entity_type_sources WHERE source_id = ?", (sid,)
            ).fetchone()
        else:
            conn.execute(
                "UPDATE entity_type_sources SET app_id = ?, table_key = ?, updated_at = ? "
                "WHERE id = ?",
                (app_id, table_key, stamp, int(existing["id"])),
            )
            row = conn.execute(
                "SELECT * FROM entity_type_sources WHERE id = ?", (int(existing["id"]),)
            ).fetchone()
        if row is None:
            raise RuntimeError("type source upsert failed")
        return TypeSourceRow.from_row(row)

    def delete_type_source_conn(self, conn: Any, workspace_id: str, type_key: str) -> None:
        conn.execute(
            "DELETE FROM entity_type_sources WHERE workspace_id = ? AND type_key = ?",
            (workspace_id, type_key),
        )


__all__ = [
    "BINDING_KIND_RECORD",
    "BINDING_KIND_REFERENCE",
    "ENTITY_STATUS_ACTIVE",
    "ENTITY_STATUS_DELETED",
    "ENTITY_STATUS_MERGED",
    "LINK_STATUS_ACTIVE",
    "AliasRow",
    "BindingRow",
    "EntityRepo",
    "EntityRow",
    "LinkRow",
    "TypeSourceRow",
    "new_alias_id",
    "new_binding_id",
    "new_entity_id",
    "new_link_id",
    "new_source_id",
]
