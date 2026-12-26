"""OctopOS-owned migrations, kept outside Octop's core migration numbering.

The fork's schema runs as an extension namespace (``octopos``) with its own
watermark in ``_extension_schema``; core migrations keep upstream's numbering
and files untouched.

Since the ``octopos-v1.0.3.1`` release baseline the extension stream is
frozen to a single baseline migration (version 55, implemented by
``migrate.ensure_octopos_schema``). Pre-baseline development databases are not
supported for upgrade; new fork migrations continue at version 56 and are
append-only.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from octop.infra.db.extension_migrations import ExtensionMigrations, apply, discover

logger = logging.getLogger(__name__)

NAMESPACE = "octopos"
MIGRATIONS_DIR = Path(__file__).with_name("octopos_migrations")


def _placeholder(db: Any) -> str:
    return "%s" if db.dialect == "postgresql" else "?"


def _table_exists(db: Any, table: str) -> bool:
    with db.connect() as conn:
        if db.dialect == "postgresql":
            row = conn.execute(
                "SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = current_schema() AND table_name = ?",
                (table,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                (table,),
            ).fetchone()
    return row is not None


def _read_int(conn: Any, sql: str, params: tuple[Any, ...]) -> int | None:
    row = conn.execute(sql, params).fetchone()
    if row is None:
        return None
    return int(row["version"] if isinstance(row, Mapping) else row[0])


def current_version(db: Any) -> int:
    """The ``octopos`` namespace watermark (0 when never applied)."""
    if not _table_exists(db, "_extension_schema"):
        return 0
    with db.connect() as conn:
        value = _read_int(
            conn,
            f"SELECT version FROM _extension_schema WHERE namespace = {_placeholder(db)}",
            (NAMESPACE,),
        )
    return 0 if value is None else value


def effective_current_version(db: Any) -> int:
    """Highest applied version across core and the ``octopos`` namespace."""
    core = 0
    if _table_exists(db, "_schema_version"):
        with db.connect() as conn:
            value = _read_int(conn, "SELECT version FROM _schema_version", ())
        core = 0 if value is None else value
    return max(core, current_version(db))


def max_discovered_version(dialect: str) -> int:
    """Highest OctopOS fork migration known to this build for *dialect*."""
    return max((version for version, _ in discover(MIGRATIONS_DIR, dialect)), default=0)


def max_supported_version(dialect: str) -> int:
    """Highest version this build can migrate to (core or fork)."""
    from octop.infra.db.migrate import _max_discovered_version

    return max(_max_discovered_version(dialect), max_discovered_version(dialect))


class _PinnedPostgresDatabase:
    """Route every ``connect()``/``transaction()`` through one connection.

    The idempotent helpers behind the extension handlers were written against
    SQLite's single shared connection: ``_ensure_light_apps_schema`` creates a
    table in one ``connect()`` block and ``_ensure_column`` then opens a nested
    ``connect()`` that must see the uncommitted CREATE. A PostgreSQL pool hands
    the nested call a different connection, so the table is invisible and the
    ALTER fails on a fresh database. Pinning restores SQLite's read-your-writes
    behaviour for the duration of one namespace's migration run.
    """

    dialect = "postgresql"

    def __init__(self, conn: Any) -> None:
        self._conn = conn

    @contextmanager
    def connect(self) -> Iterator[Any]:
        yield self._conn

    @contextmanager
    def transaction(self) -> Iterator[Any]:
        with self._conn.transaction():
            yield self._conn

    def close(self) -> None:
        """The caller owns the pinned connection; closing is a no-op here."""


def apply_octopos_migrations(db: Any) -> int:
    """Apply pending OctopOS migrations; return the namespace watermark."""
    # Imported lazily: migrate imports this module, and the helpers live there.
    from octop.infra.db.migrate import _OCTOPOS_MIGRATION_HANDLERS

    spec = ExtensionMigrations(NAMESPACE, MIGRATIONS_DIR)
    if db.dialect == "postgresql":
        with db.connect() as conn:
            return apply(_PinnedPostgresDatabase(conn), spec, handlers=_OCTOPOS_MIGRATION_HANDLERS)
    return apply(db, spec, handlers=_OCTOPOS_MIGRATION_HANDLERS)
