import { request } from "../request";

export type WorkspaceInviteRole = "admin" | "member" | "viewer";

export interface WorkspaceInvite {
  invite_id: string;
  workspace_id: string;
  role: WorkspaceInviteRole;
  created_by: number;
  expires_at: number | null;
  max_uses: number;
  used_count: number;
  status: string;
  created_at: number;
  updated_at: number;
}

export interface CreatedWorkspaceInvite extends WorkspaceInvite {
  token: string;
}

export interface AcceptedWorkspaceInvite {
  workspace_id: string;
  name: string;
  role: WorkspaceInviteRole;
}

export const workspaceInvitesApi = {
  create: (
    workspaceId: string,
    body: {
      role: WorkspaceInviteRole;
      expires_in_seconds?: number | null;
      max_uses?: number;
    },
  ) =>
    request<CreatedWorkspaceInvite>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invites`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  list: (workspaceId: string) =>
    request<WorkspaceInvite[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/invites`,
    ),

  revoke: (workspaceId: string, inviteId: string) =>
    request<void>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/invites/${encodeURIComponent(inviteId)}`,
      { method: "DELETE" },
    ),

  accept: (token: string) =>
    request<AcceptedWorkspaceInvite>(
      `/workspace-invites/${encodeURIComponent(token)}/accept`,
      { method: "POST" },
    ),
};
