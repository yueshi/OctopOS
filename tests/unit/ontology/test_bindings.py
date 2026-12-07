"""MiniApp row write → entity upsert/binding in the same transaction."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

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
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.bindings import EntityRowWriter
from octop.infra.ontology.service import EntityService, OntologyService
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.service import WorkspaceService

ONTOLOGY = {
    "version": 1,
    "types": {
        "customer": {
            "key_property": "customer_no",
            "display_property": "name",
            "properties": {
                "customer_no": {"type": "string", "required": True},
                "name": {"type": "string", "required": True},
                "active": {"type": "boolean"},
                "amount": {"type": "decimal"},
                "manager": {"type": "entity_ref", "entity_type": "customer"},
            },
        }
    },
    "relations": {},
}


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    uid = services.user_repo.create(username="owner", password_hash="h", role="user")
    team = WorkspaceService(services).create_team(uid, "Bindings")
    OntologyService(services).save_and_activate(
        actor_user_id=uid,
        workspace_id=team.workspace_id,
        ontology_json=ONTOLOGY,
    )
    agent_id = "agent_bind"
    AgentRepo(db).create(agent_id=agent_id, user_id=uid, name="Bot", workspace_id=team.workspace_id)
    apps = LightAppRepo(db)
    app = apps.create(
        agent_id=agent_id,
        owner_user_id=uid,
        name="Customers",
        workspace_id=team.workspace_id,
    )
    apps.create_table(app.app_id, "main")
    schema = Schema(
        columns=(
            Column(name="customer_no", label="No", required=True),
            Column(name="name", label="Name", required=True),
        )
    )
    apps.set_table_schema(app.app_id, "main", schema.to_json(), 1)
    writer = EntityRowWriter(
        app_repo=apps,
        entity_repo=EntityRepo(db),
        ontology_repo=OntologyRepo(db),
    )
    return {
        "db": db,
        "services": services,
        "uid": uid,
        "team": team,
        "agent_id": agent_id,
        "apps": apps,
        "app": app,
        "writer": writer,
        "entity_service": EntityService(services),
    }


def _bind(
    world: dict[str, Any],
    *,
    mode: str,
    key_columns: list[str],
    column_map: dict[str, str],
    columns: tuple[Column, ...] | None = None,
) -> Any:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    if columns is not None:
        apps.set_table_schema(app.app_id, "main", Schema(columns=columns).to_json(), 1)
    apps.set_entity_binding(
        app.app_id,
        "main",
        entity_type="customer",
        entity_mode=mode,
        entity_key_json=json.dumps(key_columns),
        entity_map_json=json.dumps(column_map),
        entity_ontology_version=1,
    )
    return world["writer"].hook_for(
        app_id=app.app_id,
        workspace_id=world["team"].workspace_id,
        table_key="main",
    )


def test_source_row_upserts_entity_and_binding(world: dict[str, Any]) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    hook = _bind(
        world,
        mode="source",
        key_columns=["customer_no"],
        column_map={"customer_no": "customer_no", "name": "name"},
    )
    _, row = apps.append_data_row(
        app.app_id,
        "main",
        {"customer_no": "C-1", "name": "Acme"},
        entity_hook=hook,
    )
    entity = EntityRepo(world["db"]).find_active_key(world["team"].workspace_id, "customer", "c-1")
    assert entity is not None
    assert entity.properties["name"] == "Acme"
    bindings = EntityRepo(world["db"]).list_bindings_for_row(app.app_id, "main", row.row_id)
    assert [(item.entity_id, item.binding_kind) for item in bindings] == [
        (entity.entity_id, "record")
    ]

    apps.delete_data_row(app.app_id, row.row_id, entity_hook=hook)
    assert EntityRepo(world["db"]).list_bindings_for_row(app.app_id, "main", row.row_id) == []
    assert (
        EntityRepo(world["db"]).find_active_key(world["team"].workspace_id, "customer", "c-1")
        is not None
    )


def test_boolean_and_decimal_bindings_normalize_row_values(world: dict[str, Any]) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    columns = (
        Column(name="customer_no", label="No", required=True),
        Column(name="name", label="Name", required=True),
        Column(name="active", label="Active", type="boolean"),
        Column(name="amount", label="Amount", type="number"),
    )
    mapping = {
        "customer_no": "customer_no",
        "name": "name",
        "active": "active",
        "amount": "amount",
    }
    hook = _bind(
        world,
        mode="source",
        key_columns=["customer_no"],
        column_map=mapping,
        columns=columns,
    )
    _, row = apps.append_data_row(
        app.app_id,
        "main",
        {
            "customer_no": "C-bool",
            "name": "Bool",
            "active": "true",
            "amount": "10.50",
        },
        entity_hook=hook,
    )
    entity = EntityRepo(world["db"]).find_active_key(
        world["team"].workspace_id, "customer", "c-bool"
    )
    assert entity is not None
    assert entity.properties["active"] is True
    assert entity.properties["amount"] == "10.5"

    projection = _bind(
        world,
        mode="projection",
        key_columns=["customer_no"],
        column_map=mapping,
        columns=columns,
    )
    apps.append_data_row(
        app.app_id,
        "main",
        {
            "customer_no": "C-bool",
            "name": "Bool",
            "active": "true",
            "amount": "10.50",
        },
        entity_hook=projection,
    )
    with pytest.raises(OctopError) as exc:
        apps.update_data_row(
            app.app_id,
            row.row_id,
            {
                "customer_no": "C-bool",
                "name": "Bool",
                "active": "false",
                "amount": "10.5",
            },
            entity_hook=projection,
        )
    assert exc.value.code is ErrorCode.ENTITY_READONLY


def test_source_property_entity_ref_is_validated(world: dict[str, Any]) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    manager = world["entity_service"].create(
        actor_user_id=world["uid"],
        workspace_id=world["team"].workspace_id,
        type_key="customer",
        properties={"customer_no": "Manager-1", "name": "Manager"},
    )
    columns = (
        Column(name="customer_no", label="No", required=True),
        Column(name="name", label="Name", required=True),
        Column(name="manager", label="Manager"),
    )
    mapping = {"customer_no": "customer_no", "name": "name", "manager": "manager"}
    hook = _bind(
        world,
        mode="source",
        key_columns=["customer_no"],
        column_map=mapping,
        columns=columns,
    )
    with pytest.raises(OctopError) as exc:
        apps.append_data_row(
            app.app_id,
            "main",
            {"customer_no": "C-ref", "name": "Ref", "manager": "ent_missing"},
            entity_hook=hook,
        )
    assert exc.value.code is ErrorCode.ENTITY_REF_INVALID
    assert apps.count_data_rows(app.app_id, "main") == 0

    apps.append_data_row(
        app.app_id,
        "main",
        {
            "customer_no": "C-ref",
            "name": "Ref",
            "manager": manager["entity_id"],
        },
        entity_hook=hook,
    )
    entity = EntityRepo(world["db"]).find_active_key(
        world["team"].workspace_id, "customer", "c-ref"
    )
    assert entity is not None
    assert entity.properties["manager"] == manager["entity_id"]


def test_key_change_rolls_back_row_and_projection_is_readonly(
    world: dict[str, Any],
) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    hook = _bind(
        world,
        mode="source",
        key_columns=["customer_no"],
        column_map={"customer_no": "customer_no", "name": "name"},
    )
    _, row = apps.append_data_row(
        app.app_id, "main", {"customer_no": "C-2", "name": "Beta"}, entity_hook=hook
    )
    with pytest.raises(OctopError) as exc:
        apps.update_data_row(
            app.app_id,
            row.row_id,
            {"customer_no": "C-3", "name": "Beta"},
            entity_hook=hook,
        )
    assert exc.value.code is ErrorCode.ENTITY_KEY_IMMUTABLE
    stored = apps.get_data_row(app.app_id, row.row_id)
    assert stored is not None and stored.values["customer_no"] == "C-2"

    entity = EntityRepo(world["db"]).find_active_key(world["team"].workspace_id, "customer", "c-2")
    assert entity is not None
    apps.set_entity_binding(
        app.app_id,
        "main",
        entity_type="customer",
        entity_mode="projection",
        entity_key_json='["customer_no"]',
        entity_map_json='{"customer_no":"customer_no","name":"name"}',
        entity_ontology_version=1,
    )
    projection_hook = _bind(
        world,
        mode="projection",
        key_columns=["customer_no"],
        column_map={"customer_no": "customer_no", "name": "name"},
    )
    with pytest.raises(OctopError) as exc:
        apps.update_data_row(
            app.app_id,
            row.row_id,
            {"customer_no": "C-2", "name": "Changed"},
            entity_hook=projection_hook,
        )
    assert exc.value.code is ErrorCode.ENTITY_READONLY


def test_entity_ref_validates_workspace_and_type(world: dict[str, Any]) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    entity = world["entity_service"].create(
        actor_user_id=world["uid"],
        workspace_id=world["team"].workspace_id,
        type_key="customer",
        properties={"customer_no": "C-9", "name": "Ref"},
    )
    columns = (
        Column(name="name", label="Name", required=True),
        Column(name="customer", label="Customer", type="entity_ref", entity_type="customer"),
    )
    apps.set_table_schema(app.app_id, "main", Schema(columns=columns).to_json(), 1)
    hook = _bind(
        world,
        mode="none",
        key_columns=[],
        column_map={},
        columns=columns,
    )
    with pytest.raises(OctopError) as exc:
        apps.append_data_row(
            app.app_id,
            "main",
            {"name": "Missing", "customer": "ent_missing"},
            entity_hook=hook,
        )
    assert exc.value.code is ErrorCode.ENTITY_REF_INVALID
    assert apps.count_data_rows(app.app_id, "main") == 0

    _, row = apps.append_data_row(
        app.app_id,
        "main",
        {"name": "Valid", "customer": entity["entity_id"]},
        entity_hook=hook,
    )
    bindings = EntityRepo(world["db"]).list_bindings_for_row(app.app_id, "main", row.row_id)
    assert [(item.entity_id, item.binding_kind) for item in bindings] == [
        (entity["entity_id"], "reference")
    ]


def test_configure_binding_rolls_back_source_claim_on_failure(
    world: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]

    def boom(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("binding write failed")

    monkeypatch.setattr(world["services"].light_app_repo, "set_entity_binding_conn", boom)
    with pytest.raises(RuntimeError):
        world["entity_service"].configure_table_binding(
            actor_user_id=world["uid"],
            workspace_id=world["team"].workspace_id,
            app_id=app.app_id,
            table_key="main",
            entity_type="customer",
            entity_mode="source",
            key_columns=["customer_no"],
            column_map={"customer_no": "customer_no", "name": "name"},
        )

    assert (
        world["services"].entity_repo.get_type_source(world["team"].workspace_id, "customer")
        is None
    )
    table = apps.get_table(app.app_id, "main")
    assert table is not None
    assert table.entity_mode == "none"


def test_configure_binding_claims_source_type(world: dict[str, Any]) -> None:
    apps: LightAppRepo = world["apps"]
    app = world["app"]
    service = world["entity_service"]
    result = service.configure_table_binding(
        actor_user_id=world["uid"],
        workspace_id=world["team"].workspace_id,
        app_id=app.app_id,
        table_key="main",
        entity_type="customer",
        entity_mode="source",
        key_columns=["customer_no"],
        column_map={"customer_no": "customer_no", "name": "name"},
    )
    assert result["entity_mode"] == "source"
    table = apps.get_table(app.app_id, "main")
    assert table is not None
    assert table.entity_type == "customer"
    assert table.entity_mode == "source"
    source_row = world["services"].entity_repo.get_type_source(
        world["team"].workspace_id, "customer"
    )
    assert source_row is not None
    assert source_row.app_id == app.app_id
    assert source_row.table_key == "main"
