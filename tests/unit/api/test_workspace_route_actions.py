"""Every collaboration-workspace route must be registered with an action."""

from octop.api.routers.workspace_route_actions import (
    WORKSPACE_ROUTE_ACTIONS,
    route_names,
)


def test_every_workspace_route_is_registered() -> None:
    assert route_names() - set(WORKSPACE_ROUTE_ACTIONS) == set()


def test_registry_has_no_stale_entries() -> None:
    assert set(WORKSPACE_ROUTE_ACTIONS) - route_names() == set()
