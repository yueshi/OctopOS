"""Workspace memory HTTP surface: roles, PII masking, archive, reindex."""

from __future__ import annotations

import pytest

from tests.support.auth import create_user


@pytest.fixture
async def env(env_with_provider):
    yield env_with_provider


async def _team(client, owner_auth, srv, members: dict[str, str]) -> str:
    created = await client.post("/api/workspaces", headers=owner_auth, json={"name": "Memory"})
    assert created.status_code == 201, created.text
    ws_id = created.json()["workspace_id"]
    for username, role in members.items():
        added = await client.post(
            f"/api/workspaces/{ws_id}/members",
            headers=owner_auth,
            json={"username": username, "role": role},
        )
        assert added.status_code == 201, added.text
    return ws_id


async def test_workspace_memory_roles_pii_and_archive(env, monkeypatch) -> None:
    client, srv, admin_auth = env
    owner = await create_user(client, admin_auth, username="mem_owner")
    member = await create_user(client, admin_auth, username="mem_member")
    viewer = await create_user(client, admin_auth, username="mem_viewer")
    outsider = await create_user(client, admin_auth, username="mem_outsider")
    ws_id = await _team(
        client,
        owner,
        srv,
        {"mem_member": "member", "mem_viewer": "viewer"},
    )
    monkeypatch.setattr(
        "octop.infra.workspaces.memory._index_for_workspace",
        lambda *_a, **_k: None,
    )
    url = f"/api/workspaces/{ws_id}/memory"

    created = await client.post(
        url,
        headers=member,
        json={"content": "客户等级规则 alpha", "summary": "分级"},
    )
    assert created.status_code == 201, created.text
    entry_id = created.json()["entry_id"]
    duplicate = await client.post(
        url,
        headers=member,
        json={"content": "客户等级规则 alpha"},
    )
    assert duplicate.status_code == 201
    assert duplicate.json()["entry_id"] == entry_id
    assert duplicate.json()["deduplicated"] is True

    found = await client.get(url, headers=viewer, params={"q": "alpha"})
    assert found.status_code == 200, found.text
    assert [row["entry_id"] for row in found.json()["entries"]] == [entry_id]

    pii = await client.post(
        url,
        headers=member,
        json={"content": "客户电话 13800138000"},
    )
    assert pii.status_code == 201, pii.text
    assert pii.json()["pii"] is True
    assert pii.json()["status"] == "needs_review"
    assert "13800138000" not in pii.json()["content"]

    viewer_pii = await client.get(url, headers=viewer, params={"q": "客户电话"})
    assert viewer_pii.status_code == 200
    assert viewer_pii.json()["entries"] == []

    owner_pii = await client.get(url, headers=owner, params={"q": "客户电话"})
    assert owner_pii.status_code == 200
    assert "13800138000" in owner_pii.json()["entries"][0]["content"]

    reviewed = await client.patch(
        f"{url}/{pii.json()['entry_id']}",
        headers=owner,
        json={"status": "active"},
    )
    assert reviewed.status_code == 200, reviewed.text
    member_pii = await client.get(url, headers=member, params={"q": "客户电话"})
    assert member_pii.status_code == 200
    assert "13800138000" not in member_pii.json()["entries"][0]["content"]
    assert member_pii.json()["entries"][0]["pii_masked"] is True

    denied = await client.delete(f"{url}/{entry_id}", headers=viewer)
    assert denied.status_code == 403
    outsider_read = await client.get(url, headers=outsider)
    assert outsider_read.status_code == 403
    deleted = await client.delete(f"{url}/{entry_id}", headers=member)
    assert deleted.status_code == 204
    gone = await client.get(url, headers=member, params={"q": "alpha"})
    assert gone.json()["entries"] == []

    reindex = await client.post(f"{url}/reindex", headers=owner)
    assert reindex.status_code == 200, reindex.text
    assert reindex.json()["indexed"] == 0

    exported = await client.get(f"{url}/export", headers=member)
    assert exported.status_code == 200, exported.text
    assert exported.json()["format"] == "octop-workspace-memory-v1"
    assert any(item["entry_id"] == pii.json()["entry_id"] for item in exported.json()["entries"])

    member_cleanup = await client.post(
        f"{url}/cleanup",
        headers=member,
        json={"older_than_days": 1, "statuses": ["deprecated"], "dry_run": True},
    )
    assert member_cleanup.status_code == 403
    cleanup = await client.post(
        f"{url}/cleanup",
        headers=owner,
        json={"older_than_days": 1, "statuses": ["deprecated"], "dry_run": True},
    )
    assert cleanup.status_code == 200, cleanup.text
    assert cleanup.json()["dry_run"] is True

    archived = await client.post(f"/api/workspaces/{ws_id}/archive", headers=owner)
    assert archived.status_code == 200, archived.text
    blocked = await client.post(
        url,
        headers=member,
        json={"content": "after archive"},
    )
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "WORKSPACE_ARCHIVED"
    still_readable = await client.get(url, headers=member, params={"q": "客户电话"})
    assert still_readable.status_code == 200
