"""Extension-owned migrations: namespace, watermark, dialect pairing."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from octop.infra.db import extension_migrations as em
from octop.infra.db.extension_migrations import ExtensionMigrations, apply, discover
from octop.infra.db.pool import SqlitePool


def _write(directory: Path, name: str, sql: str) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / name).write_text(sql, encoding="utf-8")


@pytest.fixture()
def mig_dir(tmp_path: Path) -> Path:
    d = tmp_path / "migrations"
    _write(d, "001_rooms.sql", "CREATE TABLE IF NOT EXISTS demo_rooms (id TEXT PRIMARY KEY);\n")
    _write(d, "001_rooms.pg.sql", "CREATE TABLE IF NOT EXISTS demo_rooms (id TEXT PRIMARY KEY);\n")
    _write(d, "002_members.sql", "CREATE TABLE IF NOT EXISTS demo_members (room_id TEXT);\n")
    _write(d, "002_members.pg.sql", "CREATE TABLE IF NOT EXISTS demo_members (room_id TEXT);\n")
    return d


def _tables(db: SqlitePool) -> set[str]:
    with db.connect() as conn:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
    return {r[0] for r in rows}


def test_discover_splits_dialects(mig_dir: Path) -> None:
    assert [p.name for _, p in discover(mig_dir, "sqlite")] == ["001_rooms.sql", "002_members.sql"]
    assert [p.name for _, p in discover(mig_dir, "postgresql")] == [
        "001_rooms.pg.sql",
        "002_members.pg.sql",
    ]


def test_duplicate_version_is_an_error(mig_dir: Path) -> None:
    _write(mig_dir, "002_other.sql", "SELECT 1;\n")
    with pytest.raises(RuntimeError, match="Duplicate extension migration 002"):
        discover(mig_dir, "sqlite")


def test_apply_only_pending_files(mig_dir: Path, tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    assert apply(db, ExtensionMigrations("demo", mig_dir)) == 2
    assert em.current_version(db, "demo") == 2
    assert {"demo_rooms", "demo_members", "_extension_schema"} <= _tables(db)

    # Re-running is a no-op.
    assert apply(db, ExtensionMigrations("demo", mig_dir)) == 2

    _write(mig_dir, "003_once.sql", "CREATE TABLE demo_once (id TEXT);\n")
    assert apply(db, ExtensionMigrations("demo", mig_dir)) == 3
    assert apply(db, ExtensionMigrations("demo", mig_dir)) == 3


def test_failed_file_rolls_back_and_retries(mig_dir: Path, tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    _write(
        mig_dir,
        "003_broken.sql",
        "CREATE TABLE demo_partial (id TEXT);\nTHIS IS NOT SQL;\n",
    )
    with pytest.raises(sqlite3.OperationalError):
        apply(db, ExtensionMigrations("demo", mig_dir))
    assert em.current_version(db, "demo") == 2
    assert "demo_partial" not in _tables(db)

    _write(
        mig_dir,
        "003_broken.sql",
        "CREATE TABLE demo_partial (id TEXT);\n",
    )
    assert apply(db, ExtensionMigrations("demo", mig_dir)) == 3
    assert "demo_partial" in _tables(db)


def test_namespace_is_validated(mig_dir: Path, tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    with pytest.raises(ValueError, match="invalid extension migration namespace"):
        apply(db, ExtensionMigrations("Demo; DROP", mig_dir))
