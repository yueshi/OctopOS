"""Capability declared by every Agent-scoped HTTP route.

Like ``app_route_actions`` and ``workspace_route_actions``, this registry makes
the authorization surface explicit: a new route that takes an agent id (or a
team id, which is an agent) must declare the capability it expects. The
registry test enumerates routes from every router that exposes agent-scoped
paths and fails on missing or stale entries.

Routes whose capability depends on the request (workspace file reads/writes,
for example) declare their base capability here. ``require_agent_workspace``
and ``assert_agent_workspace_path`` still escalate to ``READ_SYSTEM`` /
``WRITE_SYSTEM`` / user-memory capabilities per path.

``None`` is reserved for routes that are not agent-scoped; the current
collector only yields agent-scoped routes, so every entry below is a real
capability.
"""

from __future__ import annotations

from octop.api.routers import (
    acp,
    agent_files,
    agent_tools,
    agents,
    app_host_policy,
    autonomy,
    channels,
    cron,
    experts,
    goals,
    mbti,
    memory,
    memory_portable,
    memory_storage,
    plugins,
    proactive_care,
    skills,
    subagents,
    tasks,
    teams,
    terminal,
    uploads,
    workspace,
)
from octop.api.routers.chat import history, routes, trajectory, ws
from octop.infra.workspaces.access import AgentCapability

AGENT_ROUTE_CAPABILITIES: dict[str, AgentCapability | None] = {
    # Agent lifecycle, metadata and avatars.
    "mark_agent_read": AgentCapability.READ_CONTENT,
    "get_agent": AgentCapability.READ_CONTENT,
    "patch_agent": AgentCapability.MANAGE,
    "delete_agent": AgentCapability.MANAGE,
    "upload_agent_avatar": AgentCapability.MANAGE,
    "get_agent_avatar": AgentCapability.READ_CONTENT,
    "delete_agent_avatar": AgentCapability.MANAGE,
    "start_agent": AgentCapability.MANAGE,
    "stop_agent": AgentCapability.MANAGE,
    "reload_agent": AgentCapability.MANAGE,
    "agent_status": AgentCapability.MANAGE,
    # User-maintained memory documents and daily memory.
    "get_strong_memory": AgentCapability.READ_USER_MEMORY,
    "put_strong_memory": AgentCapability.WRITE_USER_MEMORY,
    "get_user_profile": AgentCapability.READ_USER_MEMORY,
    "put_user_profile": AgentCapability.WRITE_USER_MEMORY,
    "review_manual_memory": AgentCapability.WRITE_USER_MEMORY,
    "get_manual_memory_review": AgentCapability.READ_USER_MEMORY,
    "get_heartbeat_config": AgentCapability.MANAGE,
    "put_heartbeat_config": AgentCapability.MANAGE,
    "list_daily_memory": AgentCapability.READ_SYSTEM,
    "read_daily_memory": AgentCapability.READ_SYSTEM,
    "delete_daily_memory": AgentCapability.WRITE_SYSTEM,
    # Agent configuration.
    "get_tool_settings": AgentCapability.MANAGE,
    "put_tool_settings": AgentCapability.MANAGE,
    "patch_tool_setting": AgentCapability.MANAGE,
    "get_acp_config": AgentCapability.MANAGE,
    "put_acp_config": AgentCapability.MANAGE,
    "put_acp_tool_toggle": AgentCapability.MANAGE,
    "get_acp_runner": AgentCapability.MANAGE,
    "put_acp_runner": AgentCapability.MANAGE,
    "delete_acp_runner": AgentCapability.MANAGE,
    "get_external_sharing": AgentCapability.MANAGE,
    "update_external_sharing": AgentCapability.MANAGE,
    "set_autonomy": AgentCapability.MANAGE,
    "get_autonomy_policy": AgentCapability.MANAGE,
    "put_autonomy_policy": AgentCapability.MANAGE,
    "get_agent_inbox": AgentCapability.MANAGE,
    "get_agent_metrics": AgentCapability.MANAGE,
    "get_proactive_care_config": AgentCapability.MANAGE,
    "put_proactive_care_config": AgentCapability.MANAGE,
    # Channels.
    "list_channels": AgentCapability.MANAGE,
    "create_channel": AgentCapability.MANAGE,
    "get_channel": AgentCapability.MANAGE,
    "patch_channel": AgentCapability.MANAGE,
    "delete_channel": AgentCapability.MANAGE,
    "test_channel": AgentCapability.MANAGE,
    "probe_channel_config": AgentCapability.MANAGE,
    "dingtalk_qrcode_generate": AgentCapability.MANAGE,
    "dingtalk_qrcode_poll": AgentCapability.MANAGE,
    "wecom_qrcode_generate": AgentCapability.MANAGE,
    "wecom_qrcode_poll": AgentCapability.MANAGE,
    "qq_qrcode_generate": AgentCapability.MANAGE,
    "qq_qrcode_poll": AgentCapability.MANAGE,
    "weixin_qrcode_generate": AgentCapability.MANAGE,
    "weixin_qrcode_poll": AgentCapability.MANAGE,
    "feishu_bot_creator_start": AgentCapability.MANAGE,
    "feishu_bot_creator_poll": AgentCapability.MANAGE,
    "feishu_bot_creator_stop": AgentCapability.MANAGE,
    "yuanbao_bot_creator_start": AgentCapability.MANAGE,
    "yuanbao_bot_creator_poll": AgentCapability.MANAGE,
    "yuanbao_bot_creator_stop": AgentCapability.MANAGE,
    # Cron jobs.
    "cron_examples": AgentCapability.READ_CONTENT,
    "list_cron": AgentCapability.MANAGE,
    "create_cron": AgentCapability.MANAGE,
    "get_cron": AgentCapability.MANAGE,
    "patch_cron": AgentCapability.MANAGE,
    "delete_cron": AgentCapability.MANAGE,
    "run_now": AgentCapability.MANAGE,
    # Publishing and goals/tasks.
    "publish_agent_expert": AgentCapability.MANAGE,
    "list_agent_goals": AgentCapability.MANAGE,
    "create_agent_goal": AgentCapability.MANAGE,
    "patch_agent_goal": AgentCapability.MANAGE,
    "create_deliverable": AgentCapability.MANAGE,
    "patch_deliverable": AgentCapability.MANAGE,
    "delete_deliverable": AgentCapability.MANAGE,
    "list_agent_tasks": AgentCapability.READ_CONTENT,
    "create_agent_task": AgentCapability.MANAGE,
    "patch_agent_task": AgentCapability.MANAGE,
    "review_agent_task": AgentCapability.MANAGE,
    "list_task_reviews": AgentCapability.READ_CONTENT,
    # Agent memory database (system-scoped).
    "list_atoms": AgentCapability.READ_SYSTEM,
    "list_raw_events": AgentCapability.READ_SYSTEM,
    "list_entities": AgentCapability.READ_SYSTEM,
    "list_episodes": AgentCapability.READ_SYSTEM,
    "list_journal": AgentCapability.READ_SYSTEM,
    "list_candidates": AgentCapability.READ_SYSTEM,
    "get_raw_event": AgentCapability.READ_SYSTEM,
    "get_candidate": AgentCapability.READ_SYSTEM,
    "get_atom": AgentCapability.READ_SYSTEM,
    "get_entity": AgentCapability.READ_SYSTEM,
    "get_episode": AgentCapability.READ_SYSTEM,
    "stats_counts": AgentCapability.READ_SYSTEM,
    "stats_growth": AgentCapability.READ_SYSTEM,
    "stats_atom_kinds": AgentCapability.READ_SYSTEM,
    "recent_journal": AgentCapability.READ_SYSTEM,
    "promote_candidate": AgentCapability.WRITE_SYSTEM,
    "reject_candidate": AgentCapability.WRITE_SYSTEM,
    "deprecate_atom": AgentCapability.WRITE_SYSTEM,
    "create_atom": AgentCapability.WRITE_SYSTEM,
    "replace_atom": AgentCapability.WRITE_SYSTEM,
    "terminal_about_me": AgentCapability.READ_SYSTEM,
    "terminal_current_focus": AgentCapability.READ_SYSTEM,
    "terminal_things_you_told_me": AgentCapability.READ_SYSTEM,
    "terminal_recent_stories": AgentCapability.READ_SYSTEM,
    "terminal_entities": AgentCapability.READ_SYSTEM,
    "get_extract_config": AgentCapability.READ_SYSTEM,
    "put_extract_config": AgentCapability.WRITE_SYSTEM,
    "pack_agent_memory": AgentCapability.READ_SYSTEM,
    "adopt_agent_memory": AgentCapability.WRITE_SYSTEM,
    "doctor_agent_memory": AgentCapability.READ_SYSTEM,
    "backups": AgentCapability.READ_SYSTEM,
    "delete_backup": AgentCapability.WRITE_SYSTEM,
    "restore": AgentCapability.WRITE_SYSTEM,
    "check_storage": AgentCapability.READ_SYSTEM,
    "maintenance_status": AgentCapability.READ_SYSTEM,
    "start_maintenance": AgentCapability.WRITE_SYSTEM,
    # Plugins, skills and subagents.
    "list_agent_plugins": AgentCapability.MANAGE,
    "patch_agent_plugins": AgentCapability.MANAGE,
    "list_agent_plugin_tools": AgentCapability.MANAGE,
    "patch_agent_plugin_tools": AgentCapability.MANAGE,
    "list_skills": AgentCapability.READ_CONTENT,
    "list_skill_package_mounts": AgentCapability.MANAGE,
    "replace_skill_package_mounts": AgentCapability.MANAGE,
    "copy_skill_package_to_workspace": AgentCapability.MANAGE,
    "push_workspace_skill_to_package": AgentCapability.MANAGE,
    "get_skill": AgentCapability.READ_CONTENT,
    "export_skill_zip": AgentCapability.MANAGE,
    "export_skills_zip": AgentCapability.MANAGE,
    "create_skill": AgentCapability.MANAGE,
    "update_skill": AgentCapability.MANAGE,
    "copy_skill_from_agent": AgentCapability.MANAGE,
    "import_skill_from_url": AgentCapability.MANAGE,
    "delete_skill": AgentCapability.MANAGE,
    "enable_skill": AgentCapability.MANAGE,
    "disable_skill": AgentCapability.MANAGE,
    "hub_search_skills": AgentCapability.MANAGE,
    "hub_rankings": AgentCapability.MANAGE,
    "hub_install_skill": AgentCapability.MANAGE,
    "list_subagents": AgentCapability.MANAGE,
    "install_subagent": AgentCapability.MANAGE,
    # Expert teams (team ids are agent ids).
    "get_team": AgentCapability.MANAGE,
    "patch_team": AgentCapability.MANAGE,
    "delete_team": AgentCapability.MANAGE,
    "list_team_goals": AgentCapability.MANAGE,
    "create_team_goal": AgentCapability.MANAGE,
    "list_team_tasks": AgentCapability.MANAGE,
    "patch_team_task": AgentCapability.MANAGE,
    "get_team_runtime": AgentCapability.MANAGE,
    "start_team_drive_endpoint": AgentCapability.MANAGE,
    "pause_team_drive_endpoint": AgentCapability.MANAGE,
    "resume_team_drive_endpoint": AgentCapability.MANAGE,
    "finish_team_drive_endpoint": AgentCapability.MANAGE,
    "list_team_decisions": AgentCapability.MANAGE,
    "list_team_waits": AgentCapability.MANAGE,
    "resolve_team_wait": AgentCapability.MANAGE,
    "stop_team_drive_endpoint": AgentCapability.MANAGE,
    # Terminal and uploads.
    "terminal_context": AgentCapability.TERMINAL,
    "terminal_ws": AgentCapability.TERMINAL,
    "upload_attachment": AgentCapability.USE,
    # Agent workspace files. Path-specific capabilities are enforced by
    # ``require_agent_workspace`` / ``assert_agent_workspace_path``.
    "list_tree": AgentCapability.READ_CONTENT,
    "list_agent_artifacts": AgentCapability.READ_CONTENT,
    "create_preview_session": AgentCapability.READ_CONTENT,
    "read_file": AgentCapability.READ_CONTENT,
    "write_file": AgentCapability.WRITE_CONTENT,
    "mkdir_workspace_dir": AgentCapability.WRITE_CONTENT,
    "delete_workspace_file": AgentCapability.WRITE_CONTENT,
    "move_workspace_file": AgentCapability.WRITE_CONTENT,
    "upload_file": AgentCapability.WRITE_CONTENT,
    "download_file": AgentCapability.READ_CONTENT,
    "read_doc": AgentCapability.READ_CONTENT,
    "write_doc": AgentCapability.WRITE_CONTENT,
    "preview_media": AgentCapability.READ_CONTENT,
    "glob_files": AgentCapability.READ_CONTENT,
    "grep_files": AgentCapability.READ_CONTENT,
    "export_workspace_archive": AgentCapability.MANAGE,
    "import_workspace_archive": AgentCapability.MANAGE,
    # Chat and threads.
    "get_chat_welcome": AgentCapability.USE,
    "resume_hitl": AgentCapability.USE,
    "polish_prompt": AgentCapability.USE,
    "list_threads": AgentCapability.READ_CONTENT,
    "get_history_migration_status": AgentCapability.READ_SYSTEM,
    "start_history_migration": AgentCapability.WRITE_SYSTEM,
    "create_thread": AgentCapability.USE,
    "get_thread_context_usage": AgentCapability.READ_CONTENT,
    "get_thread_history": AgentCapability.READ_CONTENT,
    "mark_thread_read": AgentCapability.READ_CONTENT,
    "fork_thread": AgentCapability.USE,
    "rebind_session": AgentCapability.USE,
    "export_history": AgentCapability.READ_CONTENT,
    "share_thread": AgentCapability.USE,
    "unshare_thread": AgentCapability.USE,
    "patch_thread": AgentCapability.USE,
    "delete_thread": AgentCapability.USE,
    "get_thread_trajectory": AgentCapability.READ_CONTENT,
    "get_trajectory_event": AgentCapability.READ_CONTENT,
    "get_trajectory_metrics": AgentCapability.READ_CONTENT,
    "stream_thread_trajectory": AgentCapability.READ_CONTENT,
    "export_thread_trajectory": AgentCapability.READ_CONTENT,
    "dashboard_chat_ws": AgentCapability.USE,
    # MBTI routes select the agent with ``X-Octop-Agent-Id`` instead of a path.
    "get_current_mbti": AgentCapability.READ_CONTENT,
    "submit_test": AgentCapability.WRITE_ROLE_FILES,
    "apply_type": AgentCapability.WRITE_ROLE_FILES,
}


_AGENT_ROUTERS = (
    agents.router,
    agent_files.router,
    agent_tools.router,
    acp.router,
    app_host_policy.router,
    autonomy.router,
    channels.router,
    cron.router,
    experts.router,
    goals.router,
    memory.router,
    memory_portable.router,
    memory_storage.router,
    mbti.router,
    plugins.router,
    proactive_care.router,
    skills.router,
    subagents.router,
    tasks.router,
    teams.router,
    terminal.router,
    uploads.router,
    workspace.router,
    routes.router,
    history.router,
    trajectory.router,
    ws.router,
)

_AGENT_PATH_KEYS = ("{agent_id}", "{team_id}")
# These MBTI routes take the agent id from a header, not the path.
_MBTI_AGENT_ROUTES = frozenset({"get_current_mbti", "submit_test", "apply_type"})


def agent_route_names() -> set[str]:
    """Route names that target an existing agent (path or MBTI header)."""
    names: set[str] = set()
    for router in _AGENT_ROUTERS:
        for route in router.routes:
            name = str(getattr(route, "name", ""))
            path = str(getattr(route, "path", ""))
            if name and any(key in path for key in _AGENT_PATH_KEYS):
                names.add(name)
    mbti_names = {str(getattr(route, "name", "")) for route in mbti.router.routes}
    names.update(mbti_names & _MBTI_AGENT_ROUTES)
    return names


__all__ = ["AGENT_ROUTE_CAPABILITIES", "agent_route_names"]
