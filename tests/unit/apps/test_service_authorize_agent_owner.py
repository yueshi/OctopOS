"""Agent owners keep at least read access to apps hosted by their agents."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from octop.infra.apps.access import ROLE_PARTICIPATE, ROLE_VIEW, Action
from octop.infra.apps.service import AppService
from octop.infra.users.identity import User
from octop.infra.users.principals import principal_of


class _AppRepo:
    def __init__(self, permission: str | None) -> None:
        self.permission = permission

    def permission_for(self, app_id: str, user_id: int) -> str | None:
        return self.permission


class _AgentRepo:
    def __init__(self, owner_user_id: int) -> None:
        self.owner_user_id = owner_user_id

    def get(self, agent_id: str) -> SimpleNamespace:
        return SimpleNamespace(agent_id=agent_id, user_id=self.owner_user_id)


class _UserRepo:
    def __init__(self) -> None:
        self.rows = {
            1: SimpleNamespace(id=1, role="user", kind="member"),
            3: SimpleNamespace(id=3, role="user", kind="member"),
            4: SimpleNamespace(id=4, role="admin", kind="guest"),
        }

    def get(self, user_id: int) -> SimpleNamespace | None:
        return self.rows.get(user_id)


def _service(*, permission: str | None, agent_owner_id: int) -> AppService:
    return AppService(
        app_repo=_AppRepo(permission),
        agent_repo=_AgentRepo(agent_owner_id),
        user_repo=_UserRepo(),
        workspaces=SimpleNamespace(),
    )


def _app(*, owner_user_id: int = 2) -> SimpleNamespace:
    return SimpleNamespace(app_id="app-1", agent_id="agent-1", owner_user_id=owner_user_id)


def _principal(user_id: int):
    return principal_of(
        User(
            id=user_id,
            username=f"u{user_id}",
            role="user",
            display_name=None,
            kind="member",
        )
    )


def test_agent_owner_is_not_downgraded_by_explicit_participate() -> None:
    service = _service(permission=ROLE_PARTICIPATE, agent_owner_id=1)
    app = _app()

    assert service.permission_for(app, 1, is_admin=False) == ROLE_VIEW
    assert service.access_role(app, 1, is_admin=False) == ROLE_VIEW

    decision = service.authorize(_principal(1), app, Action.VIEW_APP)
    assert decision.allowed
    assert decision.role == ROLE_VIEW


def test_regular_participate_stays_participate() -> None:
    service = _service(permission=ROLE_PARTICIPATE, agent_owner_id=9)
    app = _app()

    assert service.permission_for(app, 3, is_admin=False) == ROLE_PARTICIPATE
    assert service.access_role(app, 3, is_admin=False) == ROLE_PARTICIPATE


@pytest.mark.parametrize("granted", ["view", "edit_data", "edit_structure"])
def test_agent_owner_keeps_explicit_higher_grant(granted: str) -> None:
    service = _service(permission=granted, agent_owner_id=1)
    app = _app()

    assert service.permission_for(app, 1, is_admin=False) == granted
    assert service.access_role(app, 1, is_admin=False) == granted


def test_guest_with_admin_role_is_not_admin() -> None:
    service = _service(permission=None, agent_owner_id=9)
    assert service.is_admin(4) is False
