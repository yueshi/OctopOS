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
                "customer_ref": {
                    "type": "entity_ref",
                    "entity_type": "customer",
                },
            },
        },
        "patient": {
            "key_property": "phone",
            "display_property": "phone",
            "properties": {
                "phone": {"type": "string", "required": True, "pii": "phone"},
            },
        },
        "person": {
            "key_property": "person_no",
            "display_property": "phone",
            "properties": {
                "person_no": {"type": "string", "required": True},
                "phone": {"type": "string", "required": True, "pii": "phone"},
            },
        },
    },
    "relations": {
        "placed_by": {
            "from": ["order"],
            "to": ["customer"],
            "cardinality": "many_to_one",
        },
        "paired_with": {
            "from": ["customer"],
            "to": ["customer"],
            "cardinality": "one_to_one",
        },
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
    assert owner_view["pii_masked"] is False

    member_view = world["entities"].get(
        actor_user_id=world["member_id"],
        workspace_id=world["workspace"].workspace_id,
        entity_id=created["entity_id"],
    )
    # ``shared_pii`` values are explicitly shared with workspace members.
    assert member_view["properties"]["phone"] == "13800138000"
    assert member_view["pii_masked"] is False

    viewer_view = world["entities"].search(
        actor_user_id=world["viewer_id"],
        workspace_id=world["workspace"].workspace_id,
    )
    assert "phone" not in viewer_view["entities"][0]["properties"]
    assert viewer_view["entities"][0]["pii_masked"] is True


def test_pii_key_display_alias_and_search_are_redacted(world: dict[str, Any]) -> None:
    entities = world["entities"]
    workspace_id = world["workspace"].workspace_id
    created = entities.create(
        actor_user_id=world["owner_id"],
        workspace_id=workspace_id,
        type_key="patient",
        properties={"phone": "13800138000"},
        aliases=["13800138000"],
    )
    assert created["entity_key"] == "13800138000"
    assert created["canonical_name"] == "13800138000"
    assert created["pii_masked"] is False

    owner_view = entities.get(
        actor_user_id=world["owner_id"],
        workspace_id=workspace_id,
        entity_id=created["entity_id"],
    )
    assert owner_view["entity_key"] == "13800138000"
    assert owner_view["canonical_name"] == "13800138000"
    assert owner_view["aliases"] == ["13800138000"]

    member_view = entities.get(
        actor_user_id=world["member_id"],
        workspace_id=workspace_id,
        entity_id=created["entity_id"],
    )
    assert "13800138000" not in member_view["entity_key"]
    assert "13800138000" not in member_view["canonical_name"]
    assert "13800138000" not in member_view["properties"]["phone"]
    assert member_view["aliases"]
    assert all("13800138000" not in alias for alias in member_view["aliases"])
    assert member_view["pii_masked"] is True

    viewer_view = entities.get(
        actor_user_id=world["viewer_id"],
        workspace_id=workspace_id,
        entity_id=created["entity_id"],
    )
    assert viewer_view["entity_key"] == "•••"
    assert viewer_view["canonical_name"] == "•••"
    assert "phone" not in viewer_view["properties"]
    assert viewer_view["aliases"] == []
    assert viewer_view["pii_masked"] is True

    member_list = entities.search(
        actor_user_id=world["member_id"],
        workspace_id=workspace_id,
    )
    assert [item["entity_id"] for item in member_list["entities"]] == [created["entity_id"]]
    assert "13800138000" not in member_list["entities"][0]["entity_key"]

    for user_key in ("member_id", "viewer_id"):
        assert (
            entities.search(
                actor_user_id=world[user_key],
                workspace_id=workspace_id,
                query="13800138000",
            )["entities"]
            == []
        )
    owner_results = entities.search(
        actor_user_id=world["owner_id"],
        workspace_id=workspace_id,
        query="13800138000",
    )
    assert [item["entity_id"] for item in owner_results["entities"]] == [created["entity_id"]]


def test_removed_pii_type_fails_closed_for_low_roles(world: dict[str, Any]) -> None:
    entities = world["entities"]
    workspace_id = world["workspace"].workspace_id
    created = entities.create(
        actor_user_id=world["owner_id"],
        workspace_id=workspace_id,
        type_key="patient",
        properties={"phone": "13800138000"},
    )
    trimmed = {
        **ONTOLOGY,
        "version": 2,
        "types": {key: spec for key, spec in ONTOLOGY["types"].items() if key != "patient"},
    }
    OntologyService(world["services"]).save_and_activate(
        actor_user_id=world["owner_id"],
        workspace_id=workspace_id,
        ontology_json=trimmed,
        allow_breaking=True,
    )

    member_view = entities.get(
        actor_user_id=world["member_id"],
        workspace_id=workspace_id,
        entity_id=created["entity_id"],
    )
    assert member_view["entity_key"] == "•••"
    assert member_view["canonical_name"] == "•••"
    assert member_view["properties"] == {}
    assert member_view["pii_masked"] is True

    owner_view = entities.get(
        actor_user_id=world["owner_id"],
        workspace_id=workspace_id,
        entity_id=created["entity_id"],
    )
    assert owner_view["entity_key"] == "13800138000"
    assert owner_view["properties"]["phone"] == "13800138000"


def test_search_still_matches_non_pii_types_for_low_roles(world: dict[str, Any]) -> None:
    created = _customer(world, "search-acme")
    workspace_id = world["workspace"].workspace_id
    results = world["entities"].search(
        actor_user_id=world["member_id"],
        workspace_id=workspace_id,
        query="acme",
    )
    assert [item["entity_id"] for item in results["entities"]] == [created["entity_id"]]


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


def test_entity_ref_property_is_validated(world: dict[str, Any]) -> None:
    entities = world["entities"]
    owner_id = world["owner_id"]
    workspace_id = world["workspace"].workspace_id
    customer = _customer(world, "ref-1")

    def create_order(key: str, ref: str) -> dict[str, Any]:
        return entities.create(
            actor_user_id=owner_id,
            workspace_id=workspace_id,
            type_key="order",
            properties={"order_no": key, "amount": "1.0", "customer_ref": ref},
        )

    created = create_order("ord-ref", customer["entity_id"])
    assert created["properties"]["customer_ref"] == customer["entity_id"]

    with pytest.raises(OctopError) as exc:
        entities.update(
            actor_user_id=owner_id,
            workspace_id=workspace_id,
            entity_id=created["entity_id"],
            properties={"customer_ref": "ent_missing"},
            expected_version=created["version"],
        )
    assert exc.value.code is ErrorCode.ENTITY_REF_INVALID

    with pytest.raises(OctopError) as exc:
        create_order("ord-missing", "ent_missing")
    assert exc.value.code is ErrorCode.ENTITY_REF_INVALID

    other_order = create_order("ord-other", customer["entity_id"])
    with pytest.raises(OctopError) as exc:
        create_order("ord-wrong-type", other_order["entity_id"])
    assert exc.value.code is ErrorCode.ENTITY_REF_INVALID

    winner = _customer(world, "merge-winner")
    loser = _customer(world, "merge-loser")
    entities.merge(
        actor_user_id=owner_id,
        workspace_id=workspace_id,
        winner_entity_id=winner["entity_id"],
        loser_entity_ids=[loser["entity_id"]],
    )
    with pytest.raises(OctopError) as exc:
        create_order("ord-merged", loser["entity_id"])
    assert exc.value.code is ErrorCode.ENTITY_MERGED
    assert exc.value.details == {"property": "customer_ref", "winner": winner["entity_id"]}

    other_workspace = WorkspaceService(world["services"]).create_team(owner_id, "Other")
    OntologyService(world["services"]).save_and_activate(
        actor_user_id=owner_id,
        workspace_id=other_workspace.workspace_id,
        ontology_json=ONTOLOGY,
    )
    foreign = entities.create(
        actor_user_id=owner_id,
        workspace_id=other_workspace.workspace_id,
        type_key="customer",
        properties={"customer_no": "foreign", "name": "Foreign"},
    )
    with pytest.raises(OctopError) as exc:
        create_order("ord-cross-space", foreign["entity_id"])
    assert exc.value.code is ErrorCode.ENTITY_REF_INVALID


def test_merge_rejects_relation_cardinality_conflict(world: dict[str, Any]) -> None:
    entities = world["entities"]
    workspace_id = world["workspace"].workspace_id
    owner_id = world["owner_id"]
    a = _customer(world, "card-a")
    b = _customer(world, "card-b")
    c = _customer(world, "card-c")
    d = _customer(world, "card-d")
    link_a = entities.link(
        actor_user_id=owner_id,
        workspace_id=workspace_id,
        relation_key="paired_with",
        src_entity_id=a["entity_id"],
        dst_entity_id=c["entity_id"],
    )
    link_b = entities.link(
        actor_user_id=owner_id,
        workspace_id=workspace_id,
        relation_key="paired_with",
        src_entity_id=b["entity_id"],
        dst_entity_id=d["entity_id"],
    )

    with pytest.raises(OctopError) as exc:
        entities.merge(
            actor_user_id=owner_id,
            workspace_id=workspace_id,
            winner_entity_id=a["entity_id"],
            loser_entity_ids=[b["entity_id"]],
        )
    assert exc.value.code is ErrorCode.ENTITY_RELATION_CARDINALITY
    # The transaction rolled back: the loser is still active and both links
    # keep their original endpoints.
    assert (
        entities.get(
            actor_user_id=owner_id,
            workspace_id=workspace_id,
            entity_id=b["entity_id"],
        )["entity_id"]
        == b["entity_id"]
    )
    assert [
        item["link_id"]
        for item in entities.links(
            actor_user_id=owner_id,
            workspace_id=workspace_id,
            entity_id=a["entity_id"],
        )
    ] == [link_a["link_id"]]
    assert [
        item["link_id"]
        for item in entities.links(
            actor_user_id=owner_id,
            workspace_id=workspace_id,
            entity_id=b["entity_id"],
        )
    ] == [link_b["link_id"]]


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


def test_data_quality_masks_pii_duplicate_labels(world: dict[str, Any]) -> None:
    entities = world["entities"]
    workspace_id = world["workspace"].workspace_id
    for key in ("person-a", "person-b"):
        entities.create(
            actor_user_id=world["owner_id"],
            workspace_id=workspace_id,
            type_key="person",
            properties={"person_no": key, "phone": "13800138000"},
        )

    def person_label(user_key: str) -> str:
        report = entities.data_quality(
            actor_user_id=world[user_key],
            workspace_id=workspace_id,
        )
        return next(item["label"] for item in report["duplicates"] if item["type_key"] == "person")

    assert person_label("owner_id") == "13800138000"
    assert "13800138000" not in person_label("member_id")
    assert "13800138000" not in person_label("viewer_id")


def test_entity_quota(world: dict[str, Any], monkeypatch) -> None:
    from octop.infra.ontology import service as service_module

    monkeypatch.setattr(service_module, "MAX_WORKSPACE_ENTITIES", 1)
    _customer(world, "quota-a")
    with pytest.raises(OctopError) as exc:
        _customer(world, "quota-b")
    assert exc.value.code is ErrorCode.WORKSPACE_QUOTA_EXCEEDED
