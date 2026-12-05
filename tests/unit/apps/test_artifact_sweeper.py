"""Global expired-artifact sweep."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from octop.infra.apps.artifact_sweeper import (
    ARTIFACT_SWEEP_INTERVAL_SECONDS,
    ArtifactSweeper,
    install_artifact_sweeper,
)


@pytest.mark.asyncio
async def test_artifact_sweeper_runs_one_batch(monkeypatch: pytest.MonkeyPatch) -> None:
    class _Service:
        async def purge_expired_artifacts(self, *, limit: int) -> int:
            assert limit > 0
            return 3

    monkeypatch.setattr(
        "octop.infra.apps.artifact_sweeper.build_app_service",
        lambda **_kwargs: _Service(),
    )
    sweeper = ArtifactSweeper(
        services=lambda: SimpleNamespace(repos=object()),
        workspaces=object(),
    )
    assert await sweeper.run_once() == {"removed": 3}


class _Cron:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, object]] = []

    def schedule_system_job(self, job_id: str, *, trigger: str, func: object) -> None:
        self.calls.append((job_id, trigger, func))


def test_install_artifact_sweeper_registers_system_job() -> None:
    cron = _Cron()
    sweeper = ArtifactSweeper(services=lambda: None, workspaces=object())
    install_artifact_sweeper(cron, sweeper)
    assert cron.calls == [
        (
            "artifact-sweeper",
            f"interval:{ARTIFACT_SWEEP_INTERVAL_SECONDS}",
            sweeper.run_once,
        )
    ]
