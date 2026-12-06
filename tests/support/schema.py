"""Schema-version helpers for tests after the fork/extension migration split."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from octop.infra.db.octopos_migrations import current_version as octopos_version
from octop.infra.db.pool import DatabasePool


@contextmanager
def octopos_until(version: int) -> Iterator[None]:
    """Run only fork migrations <= ``version`` (seed a pre-migration DB)."""
    from octop.infra.db import extension_migrations as em

    real = em.discover
    em.discover = lambda directory, dialect: [
        (v, p) for v, p in real(directory, dialect) if v <= version
    ]
    try:
        yield
    finally:
        em.discover = real


def core_version(db: DatabasePool) -> int:
    with db.connect() as conn:
        return int(conn.execute("SELECT version FROM _schema_version").fetchone()[0])


def schema_version(db: DatabasePool) -> int:
    """Highest applied version across core and the OctopOS namespace."""
    return max(core_version(db), octopos_version(db))


def set_core_version(db: DatabasePool, version: int) -> None:
    with db.connect() as conn:
        conn.execute("UPDATE _schema_version SET version = ?", (version,))


def set_octopos_version(db: DatabasePool, version: int) -> None:
    with db.transaction() as conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS _extension_schema ("
            "namespace TEXT PRIMARY KEY, version INTEGER NOT NULL)"
        )
        conn.execute(
            "INSERT INTO _extension_schema (namespace, version) VALUES ('octopos', ?) "
            "ON CONFLICT(namespace) DO UPDATE SET version = excluded.version",
            (version,),
        )


def has_table(db: DatabasePool, name: str) -> bool:
    with db.connect() as conn:
        if db.dialect == "postgresql":
            row = conn.execute(
                "SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = current_schema() AND table_name = ?",
                (name,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
            ).fetchone()
    return row is not None


__all__ = [
    "core_version",
    "schema_version",
    "set_core_version",
    "set_octopos_version",
    "has_table",
    "octopos_version",
    "octopos_until",
]
