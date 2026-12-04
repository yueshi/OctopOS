"""Usage attribution: shared agents bill their workspace, private ones the user."""

from __future__ import annotations

from types import SimpleNamespace

from octop.infra.agents.usage_attribution import (
    BILLING_USER,
    BILLING_WORKSPACE,
    usage_attribution,
    usage_attribution_for_agent,
)


def _row(**overrides: object) -> SimpleNamespace:
    base = {
        "agent_id": "a1",
        "workspace_id": "ws_team",
        "workspace_shared": 0,
        "is_shared": 0,
    }
    return SimpleNamespace(**{**base, **overrides})


def test_private_agent_bills_the_user() -> None:
    assert usage_attribution(_row()) == ("ws_team", BILLING_USER)


def test_workspace_shared_agent_bills_the_workspace() -> None:
    assert usage_attribution(_row(workspace_shared=1)) == ("ws_team", BILLING_WORKSPACE)


def test_platform_shared_agent_bills_the_workspace() -> None:
    assert usage_attribution(_row(is_shared=1)) == ("ws_team", BILLING_WORKSPACE)


def test_legacy_agent_without_a_workspace_stays_user_billed() -> None:
    assert usage_attribution(_row(workspace_id=None)) == (None, BILLING_USER)
    assert usage_attribution(None) == (None, BILLING_USER)


def test_attribution_through_an_optional_row_provider() -> None:
    class _Manager:
        def get_row(self, agent_id: str) -> SimpleNamespace:
            assert agent_id == "a1"
            return _row(workspace_shared=1)

    assert usage_attribution_for_agent(_Manager(), "a1") == ("ws_team", BILLING_WORKSPACE)
    assert usage_attribution_for_agent(object(), "a1") == (None, BILLING_USER)
