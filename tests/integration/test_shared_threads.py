"""Workspace-shared conversations: read-only audience, sanitization, unshare."""

from __future__ import annotations

import json

import httpx
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from octop.infra.history.projection import message_inputs
from octop.infra.server import OctopServer
from tests.support.http import chat_ws_path, ws_connect


async def _create_team(client: httpx.AsyncClient, alice_auth: dict[str, str]) -> str:
    created = await client.post("/api/workspaces", headers=alice_auth, json={"name": "Chats"})
    assert created.status_code == 201, created.text
    return created.json()["workspace_id"]


async def _add_member(
    client: httpx.AsyncClient,
    alice_auth: dict[str, str],
    workspace_id: str,
    username: str,
    role: str = "member",
) -> None:
    added = await client.post(
        f"/api/workspaces/{workspace_id}/members",
        headers=alice_auth,
        json={"username": username, "role": role},
    )
    assert added.status_code == 201, added.text


async def test_shared_thread_is_read_only_and_unshare_hides_it(
    env_alice_bob_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], dict[str, str], str],
) -> None:
    client, srv, alice_auth, bob_auth, _agent_id = env_alice_bob_agent
    assert srv.services is not None
    ws_id = await _create_team(client, alice_auth)
    await _add_member(client, alice_auth, ws_id, "bob")
    created_agent = await client.post(
        "/api/agents",
        headers=alice_auth,
        json={
            "name": "shared-chat-bot",
            "config": {"providers": ["openai"], "default_model": "openai:gpt-4o"},
            "workspace_id": ws_id,
            "workspace_shared": True,
        },
    )
    assert created_agent.status_code in (200, 201), created_agent.text
    agent_id = created_agent.json().get("agent_id") or created_agent.json()["id"]

    shared_thread = await client.post(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    shared_id = shared_thread.json()["thread_id"]
    private_thread = await client.post(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    private_id = private_thread.json()["thread_id"]

    seeded = message_inputs(
        [
            HumanMessage(content="hello shared", id="m1"),
            AIMessage(
                content="answer",
                id="m2",
                additional_kwargs={"reasoning_content": "SECRET_THINKING"},
                tool_calls=[
                    {
                        "name": "bash",
                        "args": {"cmd": "SECRET_ARGS"},
                        "id": "call1",
                    }
                ],
            ),
            ToolMessage(
                content="SECRET_TOOL_OUTPUT",
                tool_call_id="call1",
                name="bash",
                id="m3",
            ),
            AIMessage(content="done", id="m4"),
        ]
    )
    assert srv.services.thread_message_repo.append_if_ready(shared_id, seeded) == 4

    # Private threads are invisible to other workspace members.
    private_read = await client.get(
        f"/api/agents/{agent_id}/threads/{private_id}/history", headers=bob_auth
    )
    assert private_read.status_code == 403
    private_share = await client.post(
        f"/api/agents/{agent_id}/threads/{private_id}/share",
        headers=bob_auth,
        json={"workspace_id": ws_id},
    )
    assert private_share.status_code == 403

    shared = await client.post(
        f"/api/agents/{agent_id}/threads/{shared_id}/share",
        headers=alice_auth,
        json={"workspace_id": ws_id},
    )
    assert shared.status_code == 200, shared.text
    assert shared.json()["visibility"] == "workspace"

    listed = await client.get(f"/api/workspaces/{ws_id}/threads", headers=bob_auth)
    assert listed.status_code == 200, listed.text
    assert [row["thread_id"] for row in listed.json()] == [shared_id]
    assert listed.json()[0]["owner_username"] == "alice"
    assert listed.json()[0]["can_post"] is True

    # The sidebar list must not leak the creator's private session key or
    # artifacts to other members; the single-thread history endpoint already
    # strips them for shared rows.
    listed_threads = await client.get(f"/api/agents/{agent_id}/threads", headers=bob_auth)
    assert listed_threads.status_code == 200, listed_threads.text
    shared_row = next(row for row in listed_threads.json() if row["thread_id"] == shared_id)
    assert shared_row["session_key"] is None
    assert shared_row["artifacts"] == []
    assert shared_row["artifact_refs"] == []
    assert shared_row["pending_plan_path"] is None

    history = await client.get(
        f"/api/agents/{agent_id}/threads/{shared_id}/history", headers=bob_auth
    )
    assert history.status_code == 200, history.text
    body = history.json()
    assert body["shared"] is True
    rendered = json.dumps(body, ensure_ascii=False)
    assert "hello shared" in rendered
    assert "done" in rendered
    assert "bash" in rendered
    assert "SECRET_THINKING" not in rendered
    assert "SECRET_ARGS" not in rendered
    assert "SECRET_TOOL_OUTPUT" not in rendered
    assert body["hitl_pending"] is None

    member_read = await client.post(
        f"/api/agents/{agent_id}/threads/{shared_id}/read", headers=bob_auth
    )
    assert member_read.status_code == 204, member_read.text

    for method, path, kwargs in (
        ("patch", f"/api/agents/{agent_id}/threads/{shared_id}", {"json": {"title": "mine"}}),
        ("delete", f"/api/agents/{agent_id}/threads/{shared_id}", {}),
        (
            "get",
            f"/api/agents/{agent_id}/threads/{shared_id}/history/export",
            {},
        ),
        (
            "get",
            f"/api/agents/{agent_id}/threads/{shared_id}/context-usage",
            {},
        ),
    ):
        response = await getattr(client, method)(path, headers=bob_auth, **kwargs)
        assert response.status_code == 403, (method, path, response.text)

    # Viewers may read but cannot fork.
    bob = srv.services.user_repo.get_by_username("bob")
    assert bob is not None
    demoted = await client.patch(
        f"/api/workspaces/{ws_id}/members/{bob.id}",
        headers=alice_auth,
        json={"role": "viewer"},
    )
    assert demoted.status_code == 200, demoted.text
    viewer_history = await client.get(
        f"/api/agents/{agent_id}/threads/{shared_id}/history", headers=bob_auth
    )
    assert viewer_history.status_code == 200
    viewer_fork = await client.post(
        f"/api/agents/{agent_id}/threads/{shared_id}/fork",
        headers=bob_auth,
        json={"assistant_turns_from_end": 1},
    )
    assert viewer_fork.status_code == 403
    viewer_rows = await client.get(f"/api/workspaces/{ws_id}/threads", headers=bob_auth)
    assert viewer_rows.json()[0]["can_post"] is False

    # Only the creator can revoke; afterwards the audience is empty again.
    denied_unshare = await client.delete(
        f"/api/agents/{agent_id}/threads/{shared_id}/share", headers=bob_auth
    )
    assert denied_unshare.status_code == 403
    unshared = await client.delete(
        f"/api/agents/{agent_id}/threads/{shared_id}/share", headers=alice_auth
    )
    assert unshared.status_code == 204
    after = await client.get(
        f"/api/agents/{agent_id}/threads/{shared_id}/history", headers=bob_auth
    )
    assert after.status_code == 403
    empty = await client.get(f"/api/workspaces/{ws_id}/threads", headers=bob_auth)
    assert empty.status_code == 200
    assert empty.json() == []
    row = srv.services.thread_repo.get(shared_id)
    assert row is not None
    assert row.visibility == "private"
    assert row.workspace_id == ws_id


async def test_share_requires_agent_workspace_sharing(
    env_alice_bob_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], dict[str, str], str],
) -> None:
    client, _srv, alice_auth, _bob_auth, _agent_id = env_alice_bob_agent
    ws_id = await _create_team(client, alice_auth)
    created_agent = await client.post(
        "/api/agents",
        headers=alice_auth,
        json={
            "name": "private-chat-bot",
            "config": {"providers": ["openai"], "default_model": "openai:gpt-4o"},
            "workspace_id": ws_id,
            "workspace_shared": False,
        },
    )
    assert created_agent.status_code in (200, 201), created_agent.text
    agent_id = created_agent.json().get("agent_id") or created_agent.json()["id"]
    thread = await client.post(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    thread_id = thread.json()["thread_id"]

    response = await client.post(
        f"/api/agents/{agent_id}/threads/{thread_id}/share",
        headers=alice_auth,
        json={"workspace_id": ws_id},
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "FORBIDDEN"


async def test_member_can_post_and_author_is_stamped(
    env_alice_bob_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], dict[str, str], str],
) -> None:
    client, srv, alice_auth, bob_auth, _agent_id = env_alice_bob_agent
    ws_id = await _create_team(client, alice_auth)
    await _add_member(client, alice_auth, ws_id, "bob")
    created_agent = await client.post(
        "/api/agents",
        headers=alice_auth,
        json={
            "name": "collab-chat-bot",
            "config": {"providers": ["openai"], "default_model": "openai:gpt-4o"},
            "workspace_id": ws_id,
            "workspace_shared": True,
        },
    )
    assert created_agent.status_code in (200, 201), created_agent.text
    agent_id = created_agent.json().get("agent_id") or created_agent.json()["id"]
    thread = await client.post(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    thread_id = thread.json()["thread_id"]
    shared = await client.post(
        f"/api/agents/{agent_id}/threads/{thread_id}/share",
        headers=alice_auth,
        json={"workspace_id": ws_id},
    )
    assert shared.status_code == 200, shared.text

    # Both members bind their own dashboard session to the shared thread.
    owner_rebind = await client.patch(
        f"/api/agents/{agent_id}/session",
        headers=alice_auth,
        json={"thread_id": thread_id},
    )
    assert owner_rebind.status_code == 200, owner_rebind.text
    rebind = await client.patch(
        f"/api/agents/{agent_id}/session",
        headers=bob_auth,
        json={"thread_id": thread_id},
    )
    assert rebind.status_code == 200, rebind.text

    frames = []
    async with ws_connect(client._octop_app, chat_ws_path(agent_id, bob_auth)) as ws:  # type: ignore[attr-defined]
        await ws.send_json(
            {
                "type": "user_turn",
                "text": "hello from bob",
                "thread_id": thread_id,
            }
        )
        frames = await ws.drain_turn()
    assert not any(frame.get("type") == "error" for frame in frames), frames

    listed = await client.get(f"/api/agents/{agent_id}/threads", headers=bob_auth)
    assert listed.status_code == 200, listed.text
    row = next(item for item in listed.json() if item["thread_id"] == thread_id)
    assert row["shared"] is True
    assert row["can_post"] is True
    assert row["owner_username"] == "alice"
    assert row["unread_count"] == 0
    assert row["participant_count"] == 2

    owner_list = await client.get(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    owner_row = next(item for item in owner_list.json() if item["thread_id"] == thread_id)
    assert owner_row["unread_count"] == 1
    marked = await client.post(
        f"/api/agents/{agent_id}/threads/{thread_id}/read", headers=alice_auth
    )
    assert marked.status_code == 204, marked.text
    owner_list = await client.get(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    owner_row = next(item for item in owner_list.json() if item["thread_id"] == thread_id)
    assert owner_row["unread_count"] == 0

    history = await client.get(
        f"/api/agents/{agent_id}/threads/{thread_id}/history", headers=alice_auth
    )
    assert history.status_code == 200, history.text
    rendered = json.dumps(history.json(), ensure_ascii=False)
    assert "hello from bob" in rendered
    assert '"author_username": "bob"' in rendered

    # Participant rows survive a member switching their dashboard session away.
    other = await client.post(f"/api/agents/{agent_id}/threads", headers=bob_auth)
    other_id = other.json()["thread_id"]
    switched = await client.patch(
        f"/api/agents/{agent_id}/session",
        headers=bob_auth,
        json={"thread_id": other_id},
    )
    assert switched.status_code == 200, switched.text
    owner_list = await client.get(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    owner_row = next(item for item in owner_list.json() if item["thread_id"] == thread_id)
    assert owner_row["participant_count"] == 2

    bob = srv.services.user_repo.get_by_username("bob")
    assert bob is not None
    demoted = await client.patch(
        f"/api/workspaces/{ws_id}/members/{bob.id}",
        headers=alice_auth,
        json={"role": "viewer"},
    )
    assert demoted.status_code == 200, demoted.text
    viewer_list = await client.get(f"/api/agents/{agent_id}/threads", headers=bob_auth)
    viewer_row = next(item for item in viewer_list.json() if item["thread_id"] == thread_id)
    assert viewer_row["can_post"] is False
    denied = await client.patch(
        f"/api/agents/{agent_id}/session",
        headers=bob_auth,
        json={"thread_id": thread_id},
    )
    assert denied.status_code == 403

    # A viewer may still read/subscribe, but a user_turn is rejected.
    async with ws_connect(client._octop_app, chat_ws_path(agent_id, bob_auth)) as ws:  # type: ignore[attr-defined]
        await ws.send_json({"type": "subscribe", "thread_id": thread_id})
        status = await ws.receive_json()
        assert status["type"] == "turn_status"
        await ws.send_json(
            {
                "type": "user_turn",
                "text": "viewers cannot post",
                "thread_id": thread_id,
            }
        )
        frames = await ws.drain_turn()
    assert any(frame.get("type") == "error" for frame in frames), frames


async def test_workspace_admin_can_resume_member_hitl(
    env_alice_bob_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], dict[str, str], str],
) -> None:
    client, srv, alice_auth, bob_auth, _agent_id = env_alice_bob_agent
    ws_id = await _create_team(client, alice_auth)
    await _add_member(client, alice_auth, ws_id, "bob")
    created_agent = await client.post(
        "/api/agents",
        headers=alice_auth,
        json={
            "name": "hitl-collab-bot",
            "config": {"providers": ["openai"], "default_model": "openai:gpt-4o"},
            "workspace_id": ws_id,
            "workspace_shared": True,
        },
    )
    assert created_agent.status_code in (200, 201), created_agent.text
    agent_id = created_agent.json().get("agent_id") or created_agent.json()["id"]
    thread = await client.post(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    thread_id = thread.json()["thread_id"]
    shared = await client.post(
        f"/api/agents/{agent_id}/threads/{thread_id}/share",
        headers=alice_auth,
        json={"workspace_id": ws_id},
    )
    assert shared.status_code == 200, shared.text

    bob = srv.services.user_repo.get_by_username("bob")
    assert bob is not None
    store = srv.app_runtime.gateway.processor.hitl_coordinator.store
    pending = store.register(
        thread_id=thread_id,
        agent_id=agent_id,
        user_id=bob.id,
        session_key=f"{agent_id}:dashboard:{bob.id}:dm",
        channel_type="dashboard",
        action_requests=[{"name": "execute", "args": {"command": "ls"}}],
        review_configs=[{"action_name": "execute", "allowed_decisions": ["approve", "reject"]}],
    )

    agent = srv.app_runtime.agent_registry.get_agent(agent_id)

    async def resume_hitl(_thread_id: str, _decisions: object):
        yield {"type": "token", "content": "approved by owner"}

    agent.resume_hitl = resume_hitl  # type: ignore[method-assign]

    alice = srv.services.user_repo.get_by_username("alice")
    assert alice is not None
    other_pending = store.register(
        thread_id=thread_id,
        agent_id=agent_id,
        user_id=alice.id,
        session_key=f"{agent_id}:dashboard:{alice.id}:dm",
        channel_type="dashboard",
        action_requests=[{"name": "execute", "args": {"command": "pwd"}}],
        review_configs=[{"action_name": "execute", "allowed_decisions": ["approve", "reject"]}],
    )
    denied = await client.post(
        f"/api/agents/{agent_id}/chat/hitl/resume",
        headers=bob_auth,
        json={
            "thread_id": thread_id,
            "pending_id": other_pending.pending_id,
            "decisions": [{"type": "approve"}],
        },
    )
    assert denied.status_code == 403, denied.text

    resumed = await client.post(
        f"/api/agents/{agent_id}/chat/hitl/resume",
        headers=alice_auth,
        json={
            "thread_id": thread_id,
            "pending_id": pending.pending_id,
            "decisions": [{"type": "approve"}],
        },
    )
    assert resumed.status_code == 200, resumed.text
    assert '"type": "done"' in resumed.text
    assert '"type": "error"' not in resumed.text
    record = store.get(pending.pending_id)
    assert record is not None
    assert record.status == "approved"


async def test_forged_session_key_cannot_hijack_private_thread(
    env_alice_bob_agent: tuple[httpx.AsyncClient, OctopServer, dict[str, str], dict[str, str], str],
) -> None:
    client, srv, alice_auth, bob_auth, _agent_id = env_alice_bob_agent
    assert srv.services is not None
    ws_id = await _create_team(client, alice_auth)
    await _add_member(client, alice_auth, ws_id, "bob")
    created_agent = await client.post(
        "/api/agents",
        headers=alice_auth,
        json={
            "name": "hijack-chat-bot",
            "config": {"providers": ["openai"], "default_model": "openai:gpt-4o"},
            "workspace_id": ws_id,
            "workspace_shared": True,
        },
    )
    assert created_agent.status_code in (200, 201), created_agent.text
    agent_id = created_agent.json().get("agent_id") or created_agent.json()["id"]

    alice = srv.services.user_repo.get_by_username("alice")
    bob = srv.services.user_repo.get_by_username("bob")
    assert alice is not None and bob is not None
    private = await client.post(f"/api/agents/{agent_id}/threads", headers=alice_auth)
    assert private.status_code in (200, 201), private.text
    private_id = private.json()["thread_id"]
    alice_key = f"{agent_id}:dashboard:{alice.id}:dm"
    registry = srv.app_runtime.gateway.thread_registry
    await registry.rebind(
        session_key=alice_key,
        thread_id=private_id,
        agent_id=agent_id,
    )

    async with ws_connect(
        client._octop_app,  # type: ignore[attr-defined]
        chat_ws_path(agent_id, bob_auth),
    ) as ws:
        await ws.send_json(
            {
                "type": "user_turn",
                "text": "hijack",
                "session_key": alice_key,
            }
        )
        frames = [await ws.receive_json(), await ws.receive_json()]

    assert any(frame.get("type") == "error" for frame in frames), frames
    assert all(frame.get("type") != "token" for frame in frames), frames
    assert registry.get_bound_thread_id(alice_key) == private_id

    # An unbound key from another user must not create a session for Bob.
    foreign_unbound = f"{agent_id}:dashboard:{alice.id}:group"
    async with ws_connect(
        client._octop_app,  # type: ignore[attr-defined]
        chat_ws_path(agent_id, bob_auth),
    ) as ws:
        await ws.send_json(
            {
                "type": "user_turn",
                "text": "fixation",
                "session_key": foreign_unbound,
            }
        )
        unbound_frames = [await ws.receive_json(), await ws.receive_json()]

    assert any(frame.get("type") == "error" for frame in unbound_frames), unbound_frames
    assert registry.get_bound_thread_id(foreign_unbound) is None
