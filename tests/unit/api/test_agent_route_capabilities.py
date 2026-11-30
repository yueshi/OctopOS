"""Every Agent-scoped HTTP route must declare a capability."""

from __future__ import annotations

from octop.api.routers.agent_route_capabilities import (
    AGENT_ROUTE_CAPABILITIES,
    agent_route_names,
)
from octop.infra.workspaces.access import AgentCapability


def test_every_agent_route_has_a_capability_entry() -> None:
    assert agent_route_names() - set(AGENT_ROUTE_CAPABILITIES) == set()


def test_registry_has_no_stale_entries() -> None:
    assert set(AGENT_ROUTE_CAPABILITIES) - agent_route_names() == set()


def test_capability_values_are_enum_members_or_none() -> None:
    for name, capability in AGENT_ROUTE_CAPABILITIES.items():
        assert capability is None or isinstance(capability, AgentCapability), name


def test_high_risk_routes_keep_their_intended_capability() -> None:
    registry = AGENT_ROUTE_CAPABILITIES
    assert registry["terminal_ws"] is AgentCapability.TERMINAL
    assert registry["terminal_context"] is AgentCapability.TERMINAL
    assert registry["put_strong_memory"] is AgentCapability.WRITE_USER_MEMORY
    assert registry["list_atoms"] is AgentCapability.READ_SYSTEM
    assert registry["start_maintenance"] is AgentCapability.WRITE_SYSTEM
    assert registry["dashboard_chat_ws"] is AgentCapability.USE
    assert registry["write_file"] is AgentCapability.WRITE_CONTENT
    assert registry["create_skill"] is AgentCapability.MANAGE
    assert registry["apply_type"] is AgentCapability.WRITE_ROLE_FILES
    assert registry["patch_agent"] is AgentCapability.MANAGE
