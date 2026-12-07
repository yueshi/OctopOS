"""Action declared by every collaboration-workspace HTTP route.

A ``None`` action means the route is not scoped to an existing workspace
(creating a workspace) or is authenticated by an explicit device/token path.
Every route that touches an existing workspace must declare an action so a new
endpoint cannot silently fall back to an ad-hoc check.

Later phases add files, invites, memory and entities to this registry.
"""

from __future__ import annotations

from enum import StrEnum

from octop.api.routers import (
    boards,
    entities,
    ontology,
    workspace_files,
    workspace_invites,
    workspace_memory,
    workspace_pack,
    workspaces,
)


class WorkspaceRouteAction(StrEnum):
    READ = "read"
    WRITE = "write"
    MANAGE = "manage"
    MEMBERS = "members"


WORKSPACE_ROUTE_ACTIONS: dict[str, WorkspaceRouteAction | None] = {
    "list_workspaces": WorkspaceRouteAction.READ,
    "create_workspace": None,
    "get_workspace": WorkspaceRouteAction.READ,
    "update_workspace": WorkspaceRouteAction.MANAGE,
    "archive_workspace": WorkspaceRouteAction.MANAGE,
    "restore_workspace": WorkspaceRouteAction.MANAGE,
    "list_workspace_members": WorkspaceRouteAction.READ,
    "add_workspace_member": WorkspaceRouteAction.MEMBERS,
    "update_workspace_member_role": WorkspaceRouteAction.MEMBERS,
    "preview_workspace_member_removal": WorkspaceRouteAction.MEMBERS,
    "remove_workspace_member": WorkspaceRouteAction.MEMBERS,
    # Shared conversations (P3).
    "list_workspace_threads": WorkspaceRouteAction.READ,
    "list_workspace_boards": WorkspaceRouteAction.READ,
    # Ontology / Entity Center (P4).
    "get_active_ontology": WorkspaceRouteAction.READ,
    "list_ontology_versions": WorkspaceRouteAction.READ,
    "save_ontology": WorkspaceRouteAction.WRITE,
    "activate_ontology": WorkspaceRouteAction.MANAGE,
    "workspace_data_quality": WorkspaceRouteAction.READ,
    "list_entities": WorkspaceRouteAction.READ,
    "create_entity": WorkspaceRouteAction.WRITE,
    "get_entity": WorkspaceRouteAction.READ,
    "update_entity": WorkspaceRouteAction.WRITE,
    "delete_entity": WorkspaceRouteAction.MANAGE,
    "add_entity_alias": WorkspaceRouteAction.WRITE,
    "list_entity_links": WorkspaceRouteAction.READ,
    "entity_neighbors": WorkspaceRouteAction.READ,
    "create_entity_link": WorkspaceRouteAction.WRITE,
    "delete_entity_link": WorkspaceRouteAction.WRITE,
    "merge_entities": WorkspaceRouteAction.MANAGE,
    "bind_entity_record": WorkspaceRouteAction.WRITE,
    # Workspace memory (P3).
    "list_workspace_memory": WorkspaceRouteAction.READ,
    "add_workspace_memory": WorkspaceRouteAction.WRITE,
    "review_workspace_memory": WorkspaceRouteAction.MANAGE,
    "delete_workspace_memory": WorkspaceRouteAction.WRITE,
    "reindex_workspace_memory": WorkspaceRouteAction.MANAGE,
    "export_workspace_memory": WorkspaceRouteAction.READ,
    "cleanup_workspace_memory": WorkspaceRouteAction.MANAGE,
    "export_workspace_pack": WorkspaceRouteAction.MANAGE,
    "import_workspace_pack": WorkspaceRouteAction.MANAGE,
    # Shared files (P2).
    "list_workspace_files": WorkspaceRouteAction.READ,
    "read_workspace_file": WorkspaceRouteAction.READ,
    "write_workspace_file": WorkspaceRouteAction.WRITE,
    "delete_workspace_file": WorkspaceRouteAction.WRITE,
    "move_workspace_file": WorkspaceRouteAction.WRITE,
    "rebuild_workspace_file_index": WorkspaceRouteAction.MANAGE,
    "workspace_file_history": WorkspaceRouteAction.MANAGE,
    "read_workspace_file_version": WorkspaceRouteAction.MANAGE,
    "restore_workspace_file_version": WorkspaceRouteAction.MANAGE,
    "list_workspace_path_acl": WorkspaceRouteAction.MANAGE,
    "set_workspace_path_acl": WorkspaceRouteAction.MANAGE,
    "delete_workspace_path_acl": WorkspaceRouteAction.MANAGE,
    # Workspace lifecycle / agent transfer.
    "transfer_workspace_agents": WorkspaceRouteAction.MANAGE,
    "purge_workspace": WorkspaceRouteAction.MANAGE,
    # Invite links (P2).
    "create_workspace_invite": WorkspaceRouteAction.MEMBERS,
    "list_workspace_invites": WorkspaceRouteAction.MEMBERS,
    "revoke_workspace_invite": WorkspaceRouteAction.MEMBERS,
    "accept_workspace_invite": None,
}


def route_names() -> set[str]:
    routers = (
        workspaces.router,
        workspace_files.router,
        workspace_invites.router,
        workspace_memory.router,
        workspace_pack.router,
        ontology.router,
        entities.router,
        boards.workspace_router,
    )
    return {
        str(getattr(route, "name", ""))
        for router in routers
        for route in router.routes
        if getattr(route, "name", "")
    }


__all__ = [
    "WORKSPACE_ROUTE_ACTIONS",
    "WorkspaceRouteAction",
    "route_names",
]
