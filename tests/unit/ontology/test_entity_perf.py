"""P4-7 baseline: 10k app rows + 10k entity upserts through the real hook."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest

from octop.config import OctopConfig
from octop.infra.apps.models import Column, Schema
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.agents import AgentRepo
from octop.infra.db.repos.apps import LightAppRepo
from octop.infra.db.repos.entities import EntityRepo
from octop.infra.db.repos.ontology import OntologyRepo
from octop.infra.db.services import build_shared_services
from octop.infra.ontology.bindings import EntityRowWriter
from octop.infra.ontology.service import OntologyService
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.service import WorkspaceService

ROWS = 10_000

ONTOLOGY = {
    "version": 1,
    "types": {
        "customer": {
            "key_property": "customer_no",
            "display_property": "name",
            "properties": {
                "customer_no": {"type": "string", "required": True},
                "name": {"type": "string", "required": True},
                "level": {"type": "string"},
            },
        }
    },
    "relations": {},
}


@pytest.mark.slow
def test_ten_thousand_row_entity_upsert_baseline(tmp_path: Path) -> None:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    uid = services.user_repo.create(username="perf", password_hash="h", role="user")
    team = WorkspaceService(services).create_team(uid, "Perf")
    OntologyService(services).save_and_activate(
        actor_user_id=uid,
        workspace_id=team.workspace_id,
        ontology_json=ONTOLOGY,
    )
    agent_id = "agent_perf"
    AgentRepo(db).create(
        agent_id=agent_id, user_id=uid, name="Perf", workspace_id=team.workspace_id
    )
    apps = LightAppRepo(db)
    app = apps.create(
        agent_id=agent_id,
        owner_user_id=uid,
        name="Customers",
        workspace_id=team.workspace_id,
    )
    apps.create_table(app.app_id, "main")
    columns = (
        Column(name="customer_no", label="No", required=True),
        Column(name="name", label="Name", required=True),
        Column(name="level", label="Level"),
    )
    apps.set_table_schema(app.app_id, "main", Schema(columns=columns).to_json(), 1)
    apps.set_entity_binding(
        app.app_id,
        "main",
        entity_type="customer",
        entity_mode="source",
        entity_key_json='["customer_no"]',
        entity_map_json=json.dumps(
            {
                "customer_no": "customer_no",
                "name": "name",
                "level": "level",
            }
        ),
        entity_ontology_version=1,
    )
    hook = EntityRowWriter(
        app_repo=apps,
        entity_repo=EntityRepo(db),
        ontology_repo=OntologyRepo(db),
    ).hook_for(
        app_id=app.app_id,
        workspace_id=team.workspace_id,
        table_key="main",
    )
    rows = [
        {
            "customer_no": f"C-{index:06d}",
            "name": f"Customer {index}",
            "level": "A" if index % 10 == 0 else "B",
        }
        for index in range(ROWS)
    ]
    started = time.perf_counter()
    inserted = apps.append_data_rows(
        app.app_id,
        "main",
        rows,
        created_by=uid,
        entity_hook=hook,
    )
    elapsed = time.perf_counter() - started
    assert inserted == ROWS
    assert apps.count_data_rows(app.app_id, "main") == ROWS
    assert services.entity_repo.count(team.workspace_id, status="active") == ROWS

    started_query = time.perf_counter()
    entity = services.entity_repo.find_active_key(team.workspace_id, "customer", "c-000000")
    assert entity is not None
    links = services.entity_repo.list_links(team.workspace_id, entity.entity_id)
    query_elapsed = time.perf_counter() - started_query
    assert links == []
    print(
        f"\nP4-7 baseline: rows={ROWS} upsert={elapsed:.2f}s "
        f"({elapsed / ROWS * 1000:.2f} ms/row), lookup={query_elapsed * 1000:.2f} ms"
    )
    assert elapsed < 120
