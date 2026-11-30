import { request } from "../request";

export type WorkspaceMemoryStatus =
  | "active"
  | "needs_review"
  | "deprecated"
  | "deleted";

export interface WorkspaceMemoryEntry {
  entry_id: string;
  workspace_id: string;
  content: string;
  summary: string;
  source_kind: string;
  source_ref: string | null;
  author_user_id: number | null;
  status: WorkspaceMemoryStatus;
  pii: boolean;
  pii_masked: boolean;
  atom_id: string | null;
  deduplicated?: boolean;
  created_at: number;
  updated_at: number;
}

export interface WorkspaceMemoryList {
  entries: WorkspaceMemoryEntry[];
  has_more: boolean;
}

export const workspaceMemoryApi = {
  list: (
    workspaceId: string,
    options: {
      query?: string;
      limit?: number;
      offset?: number;
      status?: WorkspaceMemoryStatus | null;
    } = {},
  ) => {
    const params = new URLSearchParams();
    if (options.query?.trim()) params.set("q", options.query.trim());
    if (options.limit != null) params.set("limit", String(options.limit));
    if (options.offset != null) params.set("offset", String(options.offset));
    if (options.status !== undefined && options.status !== null) {
      params.set("status", options.status);
    }
    const qs = params.toString();
    return request<WorkspaceMemoryList>(
      `/workspaces/${encodeURIComponent(workspaceId)}/memory${
        qs ? `?${qs}` : ""
      }`,
    );
  },

  add: (
    workspaceId: string,
    body: { content: string; summary?: string; pii?: boolean },
  ) =>
    request<WorkspaceMemoryEntry>(
      `/workspaces/${encodeURIComponent(workspaceId)}/memory`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  remove: (workspaceId: string, entryId: string) =>
    request<void>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/memory/${encodeURIComponent(entryId)}`,
      { method: "DELETE" },
    ),

  review: (
    workspaceId: string,
    entryId: string,
    status: "active" | "needs_review" | "deprecated",
  ) =>
    request<WorkspaceMemoryEntry>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/memory/${encodeURIComponent(entryId)}`,
      { method: "PATCH", body: JSON.stringify({ status }) },
    ),

  exportEntries: (workspaceId: string, status?: WorkspaceMemoryStatus) => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    const qs = params.toString();
    return request<{
      format: string;
      workspace_id: string;
      exported_at: number;
      entries: WorkspaceMemoryEntry[];
    }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/memory/export${
        qs ? `?${qs}` : ""
      }`,
    );
  },

  cleanup: (
    workspaceId: string,
    body: {
      older_than_days: number;
      statuses: WorkspaceMemoryStatus[];
      dry_run: boolean;
    },
  ) =>
    request<{
      dry_run: boolean;
      candidates?: number;
      deleted?: number;
      entry_ids: string[];
    }>(`/workspaces/${encodeURIComponent(workspaceId)}/memory/cleanup`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  reindex: (workspaceId: string) =>
    request<{ indexed: number; candidates: number }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/memory/reindex`,
      { method: "POST" },
    ),
};
