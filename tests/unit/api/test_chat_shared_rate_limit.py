"""Per-user posting limit inside a shared thread."""

from __future__ import annotations

import pytest

from octop.api.routers.chat import turn as turn_mod
from octop.infra.errors import ErrorCode, OctopError


def test_shared_turn_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(turn_mod, "_SHARED_TURN_MAX", 3)
    turn_mod._shared_turn_log.clear()

    for _ in range(3):
        turn_mod._check_shared_turn_rate("thr_rate", 7)

    with pytest.raises(OctopError) as exc:
        turn_mod._check_shared_turn_rate("thr_rate", 7)
    assert exc.value.code is ErrorCode.THREAD_RATE_LIMITED

    # Another user/thread keeps its own bucket.
    turn_mod._check_shared_turn_rate("thr_rate", 8)
    turn_mod._check_shared_turn_rate("thr_other", 7)
