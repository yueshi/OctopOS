import { request } from "../request";

export type WorkspaceKind = "personal" | "team";
export type WorkspaceStatus = "active" | "archived";
export type WorkspaceRole = "owner" | "admin" | "member" | "viewer";
export type InviteRole = "admin" | "member" | "viewer";

export interface Workspace {
  workspace_id: string;
  name: string;
  kind: WorkspaceKind;
  status: WorkspaceStatus;
  role: WorkspaceRole | null;
  created_at: number;
  updated_at: number;
  member_count?: number;
  agent_count?: number;
  app_count?: number;
}

export interface WorkspaceMember {
  user_id: number;
  username: string;
  display_name: string | null;
  role: WorkspaceRole;
  status: "active" | "removed";
  joined_at: number;
  invited_by: number | null;
}

export interface SharedThread {
  thread_id: string;
  agent_id: string;
  agent_name: string;
  owner_user_id: number;
  owner_username: string;
  title: string | null;
  last_active: number;
  created_at: number;
  shared_by: number | null;
  shared_at: number | null;
  can_post: boolean;
  participant_count: number;
  unread_count: number;
}

export interface RemovalPreview {
  user_id: number;
  role: WorkspaceRole;
  counts: Record<string, number>;
  requires_transfer: boolean;
}

export const workspacesApi = {
  list: () => request<Workspace[]>("/workspaces"),

  create: (name: string) =>
    request<Workspace>("/workspaces", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  get: (workspaceId: string) =>
    request<Workspace>(`/workspaces/${encodeURIComponent(workspaceId)}`),

  rename: (workspaceId: string, name: string) =>
    request<Workspace>(`/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),

  archive: (workspaceId: string) =>
    request<Workspace>(
      `/workspaces/${encodeURIComponent(workspaceId)}/archive`,
      { method: "POST" },
    ),

  restore: (workspaceId: string) =>
    request<Workspace>(
      `/workspaces/${encodeURIComponent(workspaceId)}/restore`,
      { method: "POST" },
    ),

  sharedThreads: (workspaceId: string, limit = 100) =>
    request<SharedThread[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/threads?limit=${limit}`,
    ),

  listMembers: (workspaceId: string) =>
    request<WorkspaceMember[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members`,
    ),

  addMember: (workspaceId: string, username: string, role: InviteRole) =>
    request<WorkspaceMember>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members`,
      {
        method: "POST",
        body: JSON.stringify({ username, role }),
      },
    ),

  updateMemberRole: (
    workspaceId: string,
    userId: number,
    role: WorkspaceRole,
  ) =>
    request<WorkspaceMember>(
      `/workspaces/${encodeURIComponent(workspaceId)}/members/${userId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ role }),
      },
    ),

  removalPreview: (workspaceId: string, userId: number) =>
    request<RemovalPreview>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/members/${userId}/removal-preview`,
    ),

  removeMember: (
    workspaceId: string,
    userId: number,
    transferTo?: number | null,
  ) => {
    const query =
      transferTo != null
        ? `?transfer_to=${encodeURIComponent(transferTo)}`
        : "";
    return request<void>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/members/${userId}${query}`,
      { method: "DELETE" },
    );
  },
};
