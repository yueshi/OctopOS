"""Workspace Pack round-trip: ontology, entities, links and memory."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import build_shared_services
from octop.infra.ontology.service import EntityService, OntologyService
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.memory import WorkspaceMemoryService
from octop.infra.workspaces.pack import PACK_FORMAT, WorkspacePackService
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
            },
        },
        "order": {
            "key_property": "order_no",
            "properties": {
                "order_no": {"type": "string", "required": True},
                "amount": {"type": "decimal", "required": True},
                "customer_ref": {
                    "type": "entity_ref",
                    "entity_type": "customer",
                },
            },
        },
    },
    "relations": {
        "placed_by": {"from": ["order"], "to": ["customer"], "cardinality": "many_to_one"}
    },
}


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    uid = services.user_repo.create(username="owner", password_hash="h", role="user")
    workspaces = WorkspaceService(services)
    source = workspaces.create_team(uid, "Source")
    target = workspaces.create_team(uid, "Target")
    OntologyService(services).save_and_activate(
        actor_user_id=uid,
        workspace_id=source.workspace_id,
        ontology_json=ONTOLOGY,
    )
    entities = EntityService(services)
    customer = entities.create(
        actor_user_id=uid,
        workspace_id=source.workspace_id,
        type_key="customer",
        properties={"customer_no": "C-1", "name": "Acme"},
        aliases=["ACME"],
    )
    order = entities.create(
        actor_user_id=uid,
        workspace_id=source.workspace_id,
        type_key="order",
        properties={
            "order_no": "O-1",
            "amount": "10",
            "customer_ref": customer["entity_id"],
        },
    )
    entities.link(
        actor_user_id=uid,
        workspace_id=source.workspace_id,
        relation_key="placed_by",
        src_entity_id=order["entity_id"],
        dst_entity_id=customer["entity_id"],
    )
    WorkspaceMemoryService(services, source).add(
        actor_user_id=uid, content="customer likes fast delivery"
    )
    return {
        "services": services,
        "uid": uid,
        "source": source,
        "target": target,
        "pack_service": WorkspacePackService(services, source),
        "target_pack": WorkspacePackService(services, target),
    }


def test_export_contains_metadata(world: dict[str, Any]) -> None:
    pack = world["pack_service"].export(actor_user_id=world["uid"])
    assert pack["format"] == PACK_FORMAT
    assert pack["ontology"]["definition"]["types"]["customer"]
    assert {item["entity_key"] for item in pack["entities"]} == {"c-1", "o-1"}
    assert all(item["entity_id"].startswith("ent_") for item in pack["entities"])
    assert pack["links"][0]["relation_key"] == "placed_by"
    assert pack["memory"][0]["content"] == "customer likes fast delivery"
    assert pack["files"] == []


def test_import_maps_entity_refs_in_dependency_order(world: dict[str, Any]) -> None:
    pack = world["pack_service"].export(actor_user_id=world["uid"])
    pack["entities"] = list(reversed(pack["entities"]))

    dry = world["target_pack"].import_pack(actor_user_id=world["uid"], pack=pack, dry_run=True)
    assert dry["errors"] == [], dry
    imported = world["target_pack"].import_pack(
        actor_user_id=world["uid"], pack=pack, dry_run=False
    )
    assert imported["entities_created"] == 2, imported

    services = world["services"]
    customer = services.entity_repo.find_active_key(world["target"].workspace_id, "customer", "c-1")
    order = services.entity_repo.find_active_key(world["target"].workspace_id, "order", "o-1")
    assert customer is not None and order is not None
    assert order.properties["customer_ref"] == customer.entity_id


def test_import_rejects_dangling_entity_ref(world: dict[str, Any]) -> None:
    pack = world["pack_service"].export(actor_user_id=world["uid"])
    order_item = next(item for item in pack["entities"] if item["type_key"] == "order")
    order_item["properties"]["customer_ref"] = "ent_missing"

    dry = world["target_pack"].import_pack(actor_user_id=world["uid"], pack=pack, dry_run=True)
    assert dry["entities_would_import"] == 1
    assert dry["errors"]

    imported = world["target_pack"].import_pack(
        actor_user_id=world["uid"], pack=pack, dry_run=False
    )
    assert imported["entities_created"] == 1, imported
    assert imported["errors"]
    services = world["services"]
    assert (
        services.entity_repo.find_active_key(world["target"].workspace_id, "order", "o-1") is None
    )


def test_import_dry_run_then_real(world: dict[str, Any]) -> None:
    pack = world["pack_service"].export(actor_user_id=world["uid"])
    dry = world["target_pack"].import_pack(actor_user_id=world["uid"], pack=pack, dry_run=True)
    assert dry["entities_would_import"] == 2
    services = world["services"]
    assert services.entity_repo.count(world["target"].workspace_id) == 0
    assert services.ontology_repo.get_active(world["target"].workspace_id) is None

    imported = world["target_pack"].import_pack(
        actor_user_id=world["uid"], pack=pack, dry_run=False
    )
    assert imported["entities_created"] == 2, imported
    assert services.entity_repo.count(world["target"].workspace_id) == 2
    target_memory = WorkspaceMemoryService(services, world["target"]).search(
        actor_user_id=world["uid"], query="fast delivery"
    )
    assert len(target_memory) == 1
    customer = services.entity_repo.find_active_key(world["target"].workspace_id, "customer", "c-1")
    assert customer is not None
    order = services.entity_repo.find_active_key(world["target"].workspace_id, "order", "o-1")
    assert order is not None
    assert order.properties["customer_ref"] == customer.entity_id
    source_customer_id = next(
        item["entity_id"] for item in pack["entities"] if item["type_key"] == "customer"
    )
    assert order.properties["customer_ref"] != source_customer_id
    links = services.entity_repo.list_links(world["target"].workspace_id, customer.entity_id)
    assert len(links) == 1

    again = world["target_pack"].import_pack(actor_user_id=world["uid"], pack=pack, dry_run=False)
    assert again["entities_created"] == 0
    assert services.entity_repo.count(world["target"].workspace_id) == 2
