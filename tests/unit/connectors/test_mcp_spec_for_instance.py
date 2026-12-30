"""Per-instance MCP specs for MiniApp services and data sources."""

from __future__ import annotations

from pathlib import Path

import pytest

from octop.config import OctopConfig
from octop.infra.connectors.service import ConnectorService
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.connectors import ConnectorRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.db.repos.settings import SettingsRepo


@pytest.fixture
def env(tmp_path: Path) -> tuple[ConnectorRepo, ConnectorService]:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    with pool.transaction() as conn:
        conn.execute(
            "INSERT INTO users(id,username,password_hash,role,created_at) "
            "VALUES (1,'alice','x','user',1)"
        )
    repo = ConnectorRepo(pool)
    service = ConnectorService(
        repo=repo,
        secret_repo=SecretRepo(pool),
        settings_repo=SettingsRepo(pool),
        config=OctopConfig(),
    )
    return repo, service


async def test_remote_instance_builds_http_spec(
    env: tuple[ConnectorRepo, ConnectorService],
) -> None:
    repo, service = env
    repo.create(
        instance_id="gh1",
        user_id=1,
        kind="github",
        display_name="GitHub",
        mcp_server_name="github__gh1",
    )
    service.encrypt_and_store(instance_id="gh1", payload={"token": "ghp_test"})

    spec = await service.mcp_spec_for_instance("gh1")
    assert spec is not None
    assert spec["transport"] == "http"
    assert "api.githubcopilot.com" in spec["url"]
    assert spec["headers"]["Authorization"] == "Bearer ghp_test"


async def test_non_mcp_and_credentialless_instances_return_none(
    env: tuple[ConnectorRepo, ConnectorService],
) -> None:
    repo, service = env
    for instance_id, kind in (
        ("g1", "baidu-map"),
        ("c1", "custom-mcp"),
        ("gh_empty", "github"),
    ):
        repo.create(
            instance_id=instance_id,
            user_id=1,
            kind=kind,
            display_name=instance_id,
            mcp_server_name=instance_id,
        )

    assert await service.mcp_spec_for_instance("missing") is None
    # In-process gateway connectors never take the MCP round-trip path.
    assert await service.mcp_spec_for_instance("g1") is None
    # User-defined custom MCP documents need server selection; out of scope.
    assert await service.mcp_spec_for_instance("c1") is None
    # Credentialed connector without stored credentials.
    assert await service.mcp_spec_for_instance("gh_empty") is None
