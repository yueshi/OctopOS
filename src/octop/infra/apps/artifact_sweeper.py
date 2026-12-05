"""Process-level sweep for expired MiniApp artifacts."""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from octop.infra.apps.wiring import build_app_service
from octop.infra.db.services import SharedServices

logger = logging.getLogger(__name__)

ARTIFACT_SWEEP_INTERVAL_SECONDS = 3600
ARTIFACT_SWEEP_BATCH = 200


class ArtifactSweeper:
    """Delete expired artifact metadata/bytes once per interval."""

    def __init__(
        self,
        *,
        services: Callable[[], SharedServices | None],
        workspaces: Any,
    ) -> None:
        self._services = services
        self._workspaces = workspaces
        self._running = False

    async def run_once(self) -> dict[str, int]:
        if self._running:
            return {"skipped": 1}
        self._running = True
        try:
            services = self._services()
            if services is None:
                return {"skipped": 1}
            service = build_app_service(
                repos=services.repos,
                workspaces=self._workspaces,
            )
            removed = await service.purge_expired_artifacts(limit=ARTIFACT_SWEEP_BATCH)
            return {"removed": removed}
        except Exception:
            logger.warning("artifact sweep failed", exc_info=True)
            return {"error": 1}
        finally:
            self._running = False


def install_artifact_sweeper(
    cron_manager: Any,
    sweeper: ArtifactSweeper,
    *,
    interval_sec: int = ARTIFACT_SWEEP_INTERVAL_SECONDS,
) -> None:
    cron_manager.schedule_system_job(
        "artifact-sweeper",
        trigger=f"interval:{int(interval_sec)}",
        func=sweeper.run_once,
    )


__all__ = [
    "ARTIFACT_SWEEP_BATCH",
    "ARTIFACT_SWEEP_INTERVAL_SECONDS",
    "ArtifactSweeper",
    "install_artifact_sweeper",
]
