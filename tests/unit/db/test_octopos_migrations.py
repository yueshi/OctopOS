"""OctopOS extension migrations: one frozen baseline in their own namespace."""

from __future__ import annotations

from pathlib import Path

import octop.infra.db.migrate as migrate
from octop.infra.db.migrate import _max_discovered_version, run_migrations
from octop.infra.db.octopos_migrations import (
    MIGRATIONS_DIR,
    NAMESPACE,
    apply_octopos_migrations,
    current_version,
)
from octop.infra.db.pool import SqlitePool


def _core_version(db: SqlitePool) -> int:
    with db.connect() as conn:
        return int(conn.execute("SELECT version FROM _schema_version").fetchone()[0])


def _has_table(db: SqlitePool, name: str) -> bool:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
        ).fetchone()
    return row is not None


def _fresh(tmp_path: Path) -> SqlitePool:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    return db


def test_fresh_install_uses_both_streams(tmp_path: Path) -> None:
    db = _fresh(tmp_path)
    assert current_version(db) == 55
    assert _has_table(db, "light_apps")
    # Core stays at upstream's max; the fork's schema is a single extension baseline.
    assert _core_version(db) == _max_discovered_version("sqlite")
    assert _core_version(db) < 53


def test_second_run_is_idempotent(tmp_path: Path) -> None:
    db = _fresh(tmp_path)
    run_migrations(db)
    assert current_version(db) == 55
    assert _core_version(db) == _max_discovered_version("sqlite")


def test_extension_stream_is_a_single_baseline() -> None:
    from octop.infra.db.extension_migrations import discover

    assert [v for v, _ in discover(MIGRATIONS_DIR, "sqlite")] == [55]
    assert [v for v, _ in discover(MIGRATIONS_DIR, "postgresql")] == [55]


def test_apply_is_idempotent(tmp_path: Path) -> None:
    db = _fresh(tmp_path)
    assert apply_octopos_migrations(db) == 55
    assert apply_octopos_migrations(db) == 55
    assert NAMESPACE == "octopos"


def test_core_version_above_split_runs_its_sql(tmp_path: Path, monkeypatch) -> None:
    """A future upstream 033 must run its file, not a fork version branch.

    Fork 025-055 live in the ``octopos`` namespace; a leftover ``version ==``
    branch in the core loop would execute fork helpers for upstream's next
    migration and advance the watermark without applying its SQL.
    """
    db = _fresh(tmp_path)
    probe = tmp_path / "033_collision_probe.sql"
    probe.write_text(
        "CREATE TABLE collision_probe (id INTEGER PRIMARY KEY);\n"
        "UPDATE _schema_version SET version = 33;\n",
        encoding="utf-8",
    )
    original = migrate._discover
    monkeypatch.setattr(
        migrate,
        "_discover",
        lambda dialect: [*original(dialect), (33, probe)],
    )

    run_migrations(db)

    assert _has_table(db, "collision_probe")
    assert _core_version(db) == 33
    assert current_version(db) == 55


def test_pinned_postgres_helpers_share_one_connection() -> None:
    """Nested ensure-helper connects must see an uncommitted CREATE (PG pool
    would otherwise hand them a different connection; SQLite-only tests miss it)."""
    from contextlib import contextmanager

    from octop.infra.db.octopos_migrations import _PinnedPostgresDatabase

    class _FakeConn:
        @contextmanager
        def transaction(self):
            yield self

    conn = _FakeConn()
    pinned = _PinnedPostgresDatabase(conn)
    assert pinned.dialect == "postgresql"
    with pinned.connect() as outer:
        with pinned.connect() as inner:
            assert outer is conn and inner is conn
        with pinned.transaction() as tx:
            assert tx is conn
