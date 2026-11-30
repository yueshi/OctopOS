"""Versioned workspace ontologies (SQL only)."""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_ulid

ONTOLOGY_STATUS_DRAFT = "draft"
ONTOLOGY_STATUS_ACTIVE = "active"
ONTOLOGY_STATUS_RETIRED = "retired"


def new_ontology_id() -> str:
    return f"ont_{new_ulid()}"


@dataclass(frozen=True)
class OntologyRow:
    pk: int
    ontology_id: str
    workspace_id: str
    version: int
    status: str
    schema_json: str
    created_by: int
    created_at: int
    activated_at: int | None

    @classmethod
    def from_row(cls, r: DbRow) -> OntologyRow:
        return cls(
            pk=int(r["id"]),
            ontology_id=str(r["ontology_id"]),
            workspace_id=str(r["workspace_id"]),
            version=int(r["version"]),
            status=str(r["status"] or ONTOLOGY_STATUS_DRAFT),
            schema_json=str(r["schema_json"]),
            created_by=int(r["created_by"]),
            created_at=int(r["created_at"]),
            activated_at=int(r["activated_at"]) if r["activated_at"] is not None else None,
        )


class OntologyRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def get(self, workspace_id: str, version: int) -> OntologyRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM ontologies WHERE workspace_id = ? AND version = ?",
                (workspace_id, version),
            ).fetchone()
        return OntologyRow.from_row(row) if row else None

    def get_active(self, workspace_id: str) -> OntologyRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM ontologies WHERE workspace_id = ? AND status = ?",
                (workspace_id, ONTOLOGY_STATUS_ACTIVE),
            ).fetchone()
        return OntologyRow.from_row(row) if row else None

    def list_versions(self, workspace_id: str) -> list[OntologyRow]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM ontologies WHERE workspace_id = ? ORDER BY version DESC",
                (workspace_id,),
            ).fetchall()
        return map_rows(rows, OntologyRow)

    def next_version(self, workspace_id: str) -> int:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(version), 0) FROM ontologies WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
        return int(row[0]) + 1

    def insert_draft(
        self,
        *,
        workspace_id: str,
        version: int,
        schema_json: str,
        created_by: int,
    ) -> OntologyRow:
        oid = new_ontology_id()
        stamp = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO ontologies("
                "ontology_id, workspace_id, version, status, schema_json, "
                "created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    oid,
                    workspace_id,
                    version,
                    ONTOLOGY_STATUS_DRAFT,
                    schema_json,
                    created_by,
                    stamp,
                ),
            )
            row = conn.execute("SELECT * FROM ontologies WHERE ontology_id = ?", (oid,)).fetchone()
        if row is None:
            raise RuntimeError(f"ontology insert failed: {oid}")
        return OntologyRow.from_row(row)

    def activate(self, workspace_id: str, version: int) -> OntologyRow:
        stamp = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE ontologies SET status = ? WHERE workspace_id = ? AND status = ?",
                (ONTOLOGY_STATUS_RETIRED, workspace_id, ONTOLOGY_STATUS_ACTIVE),
            )
            conn.execute(
                "UPDATE ontologies SET status = ?, activated_at = ? "
                "WHERE workspace_id = ? AND version = ?",
                (ONTOLOGY_STATUS_ACTIVE, stamp, workspace_id, version),
            )
            row = conn.execute(
                "SELECT * FROM ontologies WHERE workspace_id = ? AND version = ?",
                (workspace_id, version),
            ).fetchone()
        if row is None:
            raise RuntimeError(f"ontology activate failed: {workspace_id}/{version}")
        return OntologyRow.from_row(row)


__all__ = [
    "ONTOLOGY_STATUS_ACTIVE",
    "ONTOLOGY_STATUS_DRAFT",
    "ONTOLOGY_STATUS_RETIRED",
    "OntologyRepo",
    "OntologyRow",
    "new_ontology_id",
]
