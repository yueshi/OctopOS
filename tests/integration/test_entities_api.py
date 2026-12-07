"""Entity Center HTTP vertical slice: ontology, entities, links, merge."""

from __future__ import annotations

import pytest

from tests.support.auth import create_user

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
            },
        },
        "order": {
            "key_property": "order_no",
            "properties": {
                "order_no": {"type": "string", "required": True},
                "amount": {"type": "decimal", "required": True},
            },
        },
        "patient": {
            "key_property": "phone",
            "display_property": "phone",
            "properties": {
                "phone": {"type": "string", "required": True, "pii": "phone"},
            },
        },
    },
    "relations": {
        "placed_by": {"from": ["order"], "to": ["customer"], "cardinality": "many_to_one"}
    },
}


@pytest.fixture
async def env(env_with_provider):
    yield env_with_provider


async def _setup(client, admin_auth) -> dict[str, object]:
    owner = await create_user(client, admin_auth, username="ent_owner")
    member = await create_user(client, admin_auth, username="ent_member")
    viewer = await create_user(client, admin_auth, username="ent_viewer")
    outsider = await create_user(client, admin_auth, username="ent_outsider")
    created = await client.post("/api/workspaces", headers=owner, json={"name": "Entities"})
    assert created.status_code == 201, created.text
    ws_id = created.json()["workspace_id"]
    for username, role in (
        ("ent_member", "member"),
        ("ent_viewer", "viewer"),
    ):
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=owner,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text
    saved = await client.post(
        f"/api/workspaces/{ws_id}/ontology",
        headers=owner,
        json={"definition": ONTOLOGY, "activate": True},
    )
    assert saved.status_code == 201, saved.text
    return {
        "ws": ws_id,
        "owner": owner,
        "member": member,
        "viewer": viewer,
        "outsider": outsider,
    }


async def _entity(client, headers, ws_id: str, type_key: str, properties: dict) -> dict:
    response = await client.post(
        f"/api/workspaces/{ws_id}/entities",
        headers=headers,
        json={"type_key": type_key, "properties": properties},
    )
    return response


async def test_entity_pii_masking_by_role(env) -> None:
    client, _srv, admin_auth = env
    ctx = await _setup(client, admin_auth)
    ws_id = str(ctx["ws"])
    created = await client.post(
        f"/api/workspaces/{ws_id}/entities",
        headers=ctx["owner"],
        json={
            "type_key": "patient",
            "properties": {"phone": "13800138000"},
            "aliases": ["13800138000"],
        },
    )
    assert created.status_code == 201, created.text
    entity_id = created.json()["entity_id"]

    async def read(headers) -> dict:
        response = await client.get(
            f"/api/workspaces/{ws_id}/entities/{entity_id}", headers=headers
        )
        assert response.status_code == 200, response.text
        return response.json()

    owner_view = await read(ctx["owner"])
    assert owner_view["entity_key"] == "13800138000"
    assert owner_view["pii_masked"] is False

    member_view = await read(ctx["member"])
    assert "13800138000" not in member_view["entity_key"]
    assert member_view["pii_masked"] is True
    assert all("13800138000" not in alias for alias in member_view["aliases"])

    viewer_view = await read(ctx["viewer"])
    assert viewer_view["entity_key"] == "•••"
    assert viewer_view["canonical_name"] == "•••"
    assert viewer_view["aliases"] == []
    assert viewer_view["pii_masked"] is True

    for headers in (ctx["member"], ctx["viewer"]):
        searched = await client.get(
            f"/api/workspaces/{ws_id}/entities",
            headers=headers,
            params={"q": "13800138000"},
        )
        assert searched.status_code == 200, searched.text
        assert searched.json()["entities"] == []
    owner_search = await client.get(
        f"/api/workspaces/{ws_id}/entities",
        headers=ctx["owner"],
        params={"q": "13800138000"},
    )
    assert [item["entity_id"] for item in owner_search.json()["entities"]] == [entity_id]


async def test_entity_vertical_slice(env) -> None:
    client, _srv, admin_auth = env
    ctx = await _setup(client, admin_auth)
    ws_id = str(ctx["ws"])
    owner = ctx["owner"]
    member = ctx["member"]
    viewer = ctx["viewer"]
    outsider = ctx["outsider"]

    created = await _entity(
        client,
        member,
        ws_id,
        "customer",
        {"customer_no": "acme-1", "name": "Acme", "phone": "13800138000"},
    )
    assert created.status_code == 201, created.text
    customer = created.json()
    duplicate = await _entity(
        client, member, ws_id, "customer", {"customer_no": "ACME-1", "name": "Acme"}
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "ENTITY_KEY_DUPLICATE"

    searched = await client.get(
        f"/api/workspaces/{ws_id}/entities", headers=viewer, params={"q": "Acme"}
    )
    assert searched.status_code == 200
    assert searched.json()["entities"][0]["entity_id"] == customer["entity_id"]

    updated = await client.patch(
        f"/api/workspaces/{ws_id}/entities/{customer['entity_id']}",
        headers=member,
        json={"properties": {"name": "Acme 2"}, "expected_version": 1},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["version"] == 2
    stale = await client.patch(
        f"/api/workspaces/{ws_id}/entities/{customer['entity_id']}",
        headers=member,
        json={"properties": {"name": "stale"}, "expected_version": 1},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "ENTITY_VERSION_CONFLICT"

    order = (
        await _entity(
            client,
            member,
            ws_id,
            "order",
            {"order_no": "ord-1", "amount": "10.5"},
        )
    ).json()
    link = await client.post(
        f"/api/workspaces/{ws_id}/links",
        headers=member,
        json={
            "relation_key": "placed_by",
            "src_entity_id": order["entity_id"],
            "dst_entity_id": customer["entity_id"],
        },
    )
    assert link.status_code == 200, link.text
    neighbors = await client.get(
        f"/api/workspaces/{ws_id}/entities/{customer['entity_id']}/neighbors",
        headers=member,
        params={"depth": 2},
    )
    assert neighbors.status_code == 200
    assert {node["entity_id"] for node in neighbors.json()["nodes"]} == {
        customer["entity_id"],
        order["entity_id"],
    }

    viewer_delete = await client.delete(
        f"/api/workspaces/{ws_id}/entities/{customer['entity_id']}", headers=viewer
    )
    assert viewer_delete.status_code == 403
    blocked = await client.delete(
        f"/api/workspaces/{ws_id}/entities/{customer['entity_id']}", headers=owner
    )
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "ENTITY_DELETE_BLOCKED"

    loser = (
        await _entity(client, member, ws_id, "customer", {"customer_no": "acme-2", "name": "Beta"})
    ).json()
    merged = await client.post(
        f"/api/workspaces/{ws_id}/entities/merge",
        headers=owner,
        json={
            "winner_entity_id": customer["entity_id"],
            "loser_entity_ids": [loser["entity_id"]],
        },
    )
    assert merged.status_code == 200, merged.text
    old_read = await client.get(
        f"/api/workspaces/{ws_id}/entities/{loser['entity_id']}", headers=member
    )
    assert old_read.status_code == 200
    assert old_read.json()["entity_id"] == customer["entity_id"]
    old_write = await client.patch(
        f"/api/workspaces/{ws_id}/entities/{loser['entity_id']}",
        headers=member,
        json={"properties": {"name": "old"}, "expected_version": 1},
    )
    assert old_write.status_code == 409
    assert old_write.json()["error"]["code"] == "ENTITY_MERGED"

    pack = await client.get(f"/api/workspaces/{ws_id}/pack", headers=owner)
    assert pack.status_code == 200, pack.text
    assert pack.json()["format"] == "octop-workspace-pack-v1"
    assert pack.json()["ontology"]["definition"]["types"]["customer"]
    assert (await client.get(f"/api/workspaces/{ws_id}/pack", headers=member)).status_code == 403

    quality = await client.get(f"/api/workspaces/{ws_id}/data-quality", headers=member)
    assert quality.status_code == 200, quality.text
    assert "customer" in quality.json()["no_source_types"]
    assert quality.json()["entity_counts"]["customer"] == 1
    assert "dangling_bindings" in quality.json()

    outsider_read = await client.get(f"/api/workspaces/{ws_id}/entities", headers=outsider)
    assert outsider_read.status_code == 403
    viewer_ontology = await client.post(
        f"/api/workspaces/{ws_id}/ontology/1/activate",
        headers=viewer,
        json={},
    )
    assert viewer_ontology.status_code == 403
