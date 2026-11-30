"""Entity service: keys, CAS, PII, relations, merge and delete guards."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import build_shared_services
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.service import EntityService, OntologyService
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.members import WorkspaceMemberService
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
                "phone": {"type": "string", "pii": "phone", "shared_pii": True},
                "level": {"type": "enum", "values": ["A", "B"]},
            },
        },
        "order": {
            "key_property": "order_no",
            "properties": {
                "order_no": {"type": "string", "required": True},
                "amount": {"type": "decimal", "required": True},
            },
        },
    },
    "relations": {
        "placed_by": {
            "from": ["order"],
            "to": ["customer"],
            "cardinality": "many_to_one",
        }
    },
}


@pytest.fixture
def world(tmp_path: Path) -> dict[str, Any]:
    db = SqlitePool(tmp_path / "octop.db")
    run_migrations(db)
    services = build_shared_services(db=db, paths=PathLayout(tmp_path), config=OctopConfig())
    owner_id = services.user_repo.create(username="owner", password_hash="h", role="user")
    member_id = services.user_repo.create(username="member", password_hash="h", role="user")
    viewer_id = services.user_repo.create(username="viewer", password_hash="h", role="user")
    workspaces = WorkspaceService(services)
    team = workspaces.create_team(owner_id, "Entities")
    members = WorkspaceMemberService(workspaces)
    members.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=member_id, role="member"
    )
    members.add_member(
        team.workspace_id, actor_user_id=owner_id, target_user_id=viewer_id, role="viewer"
    )
    OntologyService(services).save_and_activate(
        actor_user_id=owner_id,
        workspace_id=team.workspace_id,
        ontology_json=ONTOLOGY,
    )
    return {
        "services": services,
        "workspace": team,
        "owner_id": owner_id,
        "member_id": member_id,
        "viewer_id": viewer_id,
        "entities": EntityService(services),
    }


def _customer(world: dict[str, Any], key: str, **extra: Any) -> dict[str, Any]:
    return world["entities"].create(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        type_key="customer",
        properties={"customer_no": key, "name": key.title(), **extra},
    )


def test_create_key_duplicates_and_pii(world: dict[str, Any]) -> None:
    created = _customer(world, "acme-01", phone="13800138000")
    assert created["entity_key"] == "acme-01"
    assert created["canonical_name"] == "Acme-01"
    with pytest.raises(OctopError) as exc:
        _customer(world, "ACME-01")
    assert exc.value.code is ErrorCode.ENTITY_KEY_DUPLICATE

    owner_view = world["entities"].get(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=created["entity_id"],
    )
    assert owner_view["properties"]["phone"] == "13800138000"

    member_view = world["entities"].get(
        actor_user_id=world["member_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=created["entity_id"],
    )
    assert "13800138000" not in member_view["properties"]["phone"]

    viewer_view = world["entities"].search(
        actor_user_id=world["viewer_id"],
        workspace_id=world["workspace"].workspace_id,
    )
    assert "phone" not in viewer_view["entities"][0]["properties"]


def test_update_cas_and_key_immutable(world: dict[str, Any]) -> None:
    created = _customer(world, "acme-02")
    updated = world["entities"].update(
        actor_user_id=world["member_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=created["entity_id"],
        properties={"name": "ACME Updated"},
        expected_version=1,
    )
    assert updated["version"] == 2
    assert updated["canonical_name"] == "ACME Updated"
    with pytest.raises(OctopError) as exc:
        world["entities"].update(
            actor_user_id=world["member_id"],
            workspace_id=world["workspace"].workspace_id,
            entity_id=created["entity_id"],
            properties={"name": "stale"},
            expected_version=1,
        )
    assert exc.value.code is ErrorCode.ENTITY_VERSION_CONFLICT
    with pytest.raises(OctopError) as exc:
        world["entities"].update(
            actor_user_id=world["member_id"],
            workspace_id=world["workspace"].workspace_id,
            entity_id=created["entity_id"],
            properties={"customer_no": "new-key"},
            expected_version=2,
        )
    assert exc.value.code is ErrorCode.ENTITY_KEY_IMMUTABLE


def test_relation_merge_and_delete_guards(world: dict[str, Any]) -> None:
    first = _customer(world, "cust-a")
    second = _customer(world, "cust-b")
    order = world["entities"].create(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        type_key="order",
        properties={"order_no": "ord-1", "amount": "99.50"},
    )
    link = world["entities"].link(
        actor_user_id=world["member_id"],
        workspace_id=world["workspace"].workspace_id,
        relation_key="placed_by",
        src_entity_id=order["entity_id"],
        dst_entity_id=second["entity_id"],
    )
    with pytest.raises(OctopError) as exc:
        world["entities"].link(
            actor_user_id=world["member_id"],
            workspace_id=world["workspace"].workspace_id,
            relation_key="placed_by",
            src_entity_id=order["entity_id"],
            dst_entity_id=second["entity_id"],
        )
    assert exc.value.code is ErrorCode.ENTITY_RELATION_CARDINALITY

    merged = world["entities"].merge(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        winner_entity_id=first["entity_id"],
        loser_entity_ids=[second["entity_id"]],
    )
    assert merged["entity_id"] == first["entity_id"]
    links = world["entities"].links(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=first["entity_id"],
    )
    assert [item["link_id"] for item in links] == [link["link_id"]]
    resolved = world["entities"].get(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=second["entity_id"],
    )
    assert resolved["entity_id"] == first["entity_id"]
    with pytest.raises(OctopError) as exc:
        world["entities"].update(
            actor_user_id=world["owner_id"],
            workspace_id=world["workspace"].workspace_id,
            entity_id=second["entity_id"],
            properties={"name": "old"},
            expected_version=1,
        )
    assert exc.value.code is ErrorCode.ENTITY_MERGED

    with pytest.raises(OctopError) as exc:
        world["entities"].delete(
            actor_user_id=world["owner_id"],
            workspace_id=world["workspace"].workspace_id,
            entity_id=first["entity_id"],
        )
    assert exc.value.code is ErrorCode.ENTITY_DELETE_BLOCKED
    world["entities"].delete(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=first["entity_id"],
        force=True,
    )
    with pytest.raises(OctopError):
        world["entities"].get(
            actor_user_id=world["owner_id"],
            workspace_id=world["workspace"].workspace_id,
            entity_id=first["entity_id"],
        )


def test_data_quality_reports_duplicates_and_orphans(world: dict[str, Any]) -> None:
    first = _customer(world, "dup-a")
    second = _customer(world, "dup-b")
    world["entities"].update(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=second["entity_id"],
        properties={"name": "Dup-A"},
        expected_version=1,
    )
    report = world["entities"].data_quality(
        actor_user_id=world["owner_id"],
        workspace_id=world["workspace"].workspace_id,
    )
    labels = {item["label"]: item["entity_ids"] for item in report["duplicates"]}
    assert set(labels.get("dup-a", [])) == {first["entity_id"], second["entity_id"]}
    orphan_ids = {item["entity_id"] for item in report["orphans"]}
    assert {first["entity_id"], second["entity_id"]}.issubset(orphan_ids)


def test_entity_quota(world: dict[str, Any], monkeypatch) -> None:
    from octop.infra.ontology import service as service_module

    monkeypatch.setattr(service_module, "MAX_WORKSPACE_ENTITIES", 1)
    _customer(world, "quota-a")
    with pytest.raises(OctopError) as exc:
        _customer(world, "quota-b")
    assert exc.value.code is ErrorCode.WORKSPACE_QUOTA_EXCEEDED
