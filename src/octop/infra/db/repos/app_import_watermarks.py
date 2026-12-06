"""light_app_import_watermarks — guard event-driven ``replace`` imports.

A watermark is scoped by app, table and external source. A newer snapshot is
identified by a monotonic ``snapshot_version`` and/or the event's
``occurred_at``; equal versions fall back to the occurrence time.
"""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos._base import DbRow, now_ts


@dataclass(frozen=True)
class LightAppImportWatermarkRow:
    app_id: str
    table_key: str
    source_key: str
    snapshot_version: int
    occurred_at: int
    updated_at: int

    @classmethod
    def from_row(cls, row: DbRow) -> LightAppImportWatermarkRow:
        return cls(
            app_id=str(row["app_id"]),
            table_key=str(row["table_key"]),
            source_key=str(row["source_key"]),
            snapshot_version=int(row["snapshot_version"] or 0),
            occurred_at=int(row["occurred_at"] or 0),
            updated_at=int(row["updated_at"] or 0),
        )


class LightAppImportWatermarkRepo:
    def __init__(self, db: DatabasePool) -> None:
        self._db = db

    def get(
        self,
        app_id: str,
        table_key: str,
        source_key: str,
    ) -> LightAppImportWatermarkRow | None:
        with self._db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM light_app_import_watermarks "
                "WHERE app_id = ? AND table_key = ? AND source_key = ?",
                (app_id, table_key, source_key),
            ).fetchone()
        return LightAppImportWatermarkRow.from_row(row) if row is not None else None

    @staticmethod
    def is_stale(
        row: LightAppImportWatermarkRow | None,
        *,
        snapshot_version: int | None,
        occurred_at: int | None,
    ) -> bool:
        """True when the incoming snapshot is not newer than the stored one."""
        if row is None:
            return False
        if snapshot_version is not None:
            if snapshot_version < row.snapshot_version:
                return True
            if snapshot_version == row.snapshot_version and occurred_at is not None:
                return occurred_at < row.occurred_at
            return False
        if occurred_at is not None:
            return occurred_at < row.occurred_at
        return False

    def record(
        self,
        app_id: str,
        table_key: str,
        source_key: str,
        *,
        snapshot_version: int | None = None,
        occurred_at: int | None = None,
        now: int | None = None,
    ) -> None:
        """Store a watermark without ever lowering an existing one."""
        version = int(snapshot_version or 0)
        occurred = int(occurred_at or 0)
        updated = int(now if now is not None else now_ts())
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO light_app_import_watermarks("
                "app_id, table_key, source_key, snapshot_version, occurred_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(app_id, table_key, source_key) DO UPDATE SET "
                "snapshot_version = excluded.snapshot_version, "
                "occurred_at = excluded.occurred_at, "
                "updated_at = excluded.updated_at "
                "WHERE excluded.snapshot_version > light_app_import_watermarks.snapshot_version "
                "OR (excluded.snapshot_version = light_app_import_watermarks.snapshot_version "
                "AND excluded.occurred_at > light_app_import_watermarks.occurred_at)",
                (app_id, table_key, source_key, version, occurred, updated),
            )


__all__ = ["LightAppImportWatermarkRepo", "LightAppImportWatermarkRow"]
