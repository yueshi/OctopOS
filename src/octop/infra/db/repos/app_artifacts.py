"""light_app_artifacts — SQL only.

Artifact bytes live in the owning app's workspace; this repo owns the
control-plane metadata used for listing, ACL, quotas and publication.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, map_rows, now_ts
from octop.infra.utils.ulid import new_short_id


def _metadata(raw: object) -> dict[str, Any]:
    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


@dataclass(frozen=True)
class LightAppArtifactRow:
    artifact_id: str
    pk: int
    app_id: str
    table_key: str
    row_id: str
    kind: str
    name: str
    mime: str
    bytes: int
    sha256: str
    storage_path: str
    visibility: str
    source: str
    metadata: dict[str, Any]
    created_by: int
    agent_id: str
    task_id: str
    expires_at: int | None
    retention_days: int
    created_at: int
    updated_at: int

    @classmethod
    def from_row(cls, r: DbRow) -> LightAppArtifactRow:
        return cls(
            artifact_id=str(r["artifact_id"]),
            pk=int(r["id"]),
            app_id=str(r["app_id"]),
            table_key=str(r["table_key"] or ""),
            row_id=str(r["row_id"] or ""),
            kind=str(r["kind"] or "file"),
            name=str(r["name"]),
            mime=str(r["mime"] or "application/octet-stream"),
            bytes=int(r["bytes"] or 0),
            sha256=str(r["sha256"] or ""),
            storage_path=str(r["storage_path"]),
            visibility=str(r["visibility"] or "private"),
            source=str(r["source"] or "human_upload"),
            metadata=_metadata(r["metadata_json"]),
            created_by=int(r["created_by"]),
            agent_id=str(r["agent_id"] or ""),
            task_id=str(r["task_id"] or ""),
            expires_at=(int(r["expires_at"]) if r["expires_at"] is not None else None),
            retention_days=int(r["retention_days"] or 0),
            created_at=int(r["created_at"]),
            updated_at=int(r["updated_at"]),
        )


class LightAppArtifactRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def allocate_id(self) -> str:
        for _ in range(16):
            artifact_id = f"art_{new_short_id(12)}"
            if self.get(artifact_id) is None:
                return artifact_id
        raise RuntimeError("failed to allocate unique artifact id")

    def get(self, artifact_id: str) -> LightAppArtifactRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM light_app_artifacts WHERE artifact_id = ?",
                (artifact_id,),
            ).fetchone()
        return LightAppArtifactRow.from_row(row) if row else None

    def list_for_app(
        self,
        app_id: str,
        *,
        kind: str | None = None,
        table_key: str | None = None,
        row_id: str | None = None,
        visibility: str | None = None,
        limit: int = 200,
    ) -> list[LightAppArtifactRow]:
        clauses = ["app_id = ?"]
        params: list[Any] = [app_id]
        for column, value in (
            ("kind", kind),
            ("table_key", table_key),
            ("row_id", row_id),
            ("visibility", visibility),
        ):
            if value is not None:
                clauses.append(f"{column} = ?")
                params.append(value)
        params.append(max(1, min(limit, 500)))
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM light_app_artifacts WHERE "
                + " AND ".join(clauses)
                + " ORDER BY created_at DESC, id DESC LIMIT ?",
                tuple(params),
            ).fetchall()
        return map_rows(rows, LightAppArtifactRow)

    def list_expired(
        self,
        now: int,
        *,
        limit: int = 50,
        app_id: str | None = None,
    ) -> list[LightAppArtifactRow]:
        clauses = ["expires_at IS NOT NULL", "expires_at <= ?"]
        params: list[Any] = [now]
        if app_id is not None:
            clauses.append("app_id = ?")
            params.append(app_id)
        params.append(max(1, min(limit, 500)))
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM light_app_artifacts WHERE "
                + " AND ".join(clauses)
                + " ORDER BY expires_at, id LIMIT ?",
                tuple(params),
            ).fetchall()
        return map_rows(rows, LightAppArtifactRow)

    def sum_bytes_for_app(self, app_id: str) -> int:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(SUM(bytes), 0) AS total FROM light_app_artifacts WHERE app_id = ?",
                (app_id,),
            ).fetchone()
        return int(row["total"] or 0) if row else 0

    def create(
        self,
        *,
        artifact_id: str,
        app_id: str,
        table_key: str,
        row_id: str,
        kind: str,
        name: str,
        mime: str,
        bytes: int,
        sha256: str,
        storage_path: str,
        visibility: str,
        source: str,
        metadata: dict[str, Any],
        created_by: int,
        agent_id: str,
        task_id: str = "",
        expires_at: int | None = None,
        retention_days: int = 0,
    ) -> LightAppArtifactRow:
        ts = now_ts()
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO light_app_artifacts("
                "artifact_id, app_id, table_key, row_id, kind, name, mime, bytes, "
                "sha256, storage_path, visibility, source, metadata_json, created_by, "
                "agent_id, task_id, expires_at, retention_days, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    artifact_id,
                    app_id,
                    table_key,
                    row_id,
                    kind,
                    name,
                    mime,
                    bytes,
                    sha256,
                    storage_path,
                    visibility,
                    source,
                    json.dumps(metadata, ensure_ascii=False),
                    created_by,
                    agent_id,
                    task_id,
                    expires_at,
                    retention_days,
                    ts,
                    ts,
                ),
            )
        row = self.get(artifact_id)
        if row is None:
            raise RuntimeError("artifact insert failed")
        return row

    def delete(self, artifact_id: str) -> bool:
        with self._db.transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM light_app_artifacts WHERE artifact_id = ?",
                (artifact_id,),
            )
        return int(cursor.rowcount or 0) > 0

    def set_visibility(self, artifact_id: str, visibility: str) -> None:
        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE light_app_artifacts SET visibility = ?, updated_at = ? "
                "WHERE artifact_id = ?",
                (visibility, now_ts(), artifact_id),
            )

    def set_target(
        self,
        artifact_id: str,
        *,
        table_key: str,
        row_id: str,
        visibility: str | None = None,
    ) -> None:
        values: dict[str, Any] = {
            "table_key": table_key,
            "row_id": row_id,
            "updated_at": now_ts(),
        }
        if visibility is not None:
            values["visibility"] = visibility
        assignments = ", ".join(f"{key} = ?" for key in values)
        with self._db.transaction() as conn:
            conn.execute(
                f"UPDATE light_app_artifacts SET {assignments} WHERE artifact_id = ?",
                (*values.values(), artifact_id),
            )
