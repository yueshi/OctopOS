import { request, requestBlob } from "../request";

export type WorkspaceFileKind = "file" | "dir";

export interface WorkspaceFileEntry {
  path: string;
  name: string;
  kind: WorkspaceFileKind;
  size: number;
  version: number;
  sha256: string;
  modified_at: string | null;
}

export interface WorkspaceFileWriteResult {
  path: string;
  version: number;
  size: number;
  sha256: string;
}

export interface WorkspaceFileVersion {
  path: string;
  version: number;
  size: number;
  sha256: string;
  actor_user_id: number | null;
  created_at: number;
}

export type WorkspacePathAclRole = "viewer" | "member" | "admin";

export interface WorkspacePathAclRule {
  path: string;
  read_role: WorkspacePathAclRole;
  write_role: WorkspacePathAclRole;
  updated_at: number;
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

export const workspaceFilesApi = {
  list: (workspaceId: string, path = ".") =>
    request<WorkspaceFileEntry[]>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/files?path=${encodeURIComponent(path)}`,
    ),

  read: (workspaceId: string, path: string): Promise<Blob> =>
    requestBlob(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/${encodePath(
        path,
      )}`,
    ),

  write: (
    workspaceId: string,
    path: string,
    body: Blob | string,
    expectedVersion?: number,
  ) =>
    request<WorkspaceFileWriteResult>(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/${encodePath(
        path,
      )}`,
      {
        method: "PUT",
        headers: expectedVersion
          ? { "If-Match": `"${expectedVersion}"` }
          : undefined,
        body,
      },
    ),

  remove: (workspaceId: string, path: string, expectedVersion: number) =>
    request<void>(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/${encodePath(
        path,
      )}`,
      {
        method: "DELETE",
        headers: { "If-Match": `"${expectedVersion}"` },
      },
    ),

  move: (
    workspaceId: string,
    source: string,
    destination: string,
    expectedVersion: number,
  ) =>
    request<WorkspaceFileWriteResult>(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/move`,
      {
        method: "POST",
        headers: { "If-Match": `"${expectedVersion}"` },
        body: JSON.stringify({ source, destination }),
      },
    ),

  rebuildIndex: (workspaceId: string) =>
    request<{ indexed: number; removed: number }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/rebuild-index`,
      { method: "POST" },
    ),

  history: (workspaceId: string, path: string, limit = 50) =>
    request<WorkspaceFileVersion[]>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/file-history?path=${encodeURIComponent(path)}&limit=${limit}`,
    ),

  readVersion: (
    workspaceId: string,
    path: string,
    version: number,
  ): Promise<Blob> =>
    requestBlob(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/file-version?path=${encodeURIComponent(path)}&version=${version}`,
    ),

  restore: (
    workspaceId: string,
    path: string,
    version: number,
    expectedVersion: number,
  ) =>
    request<WorkspaceFileWriteResult>(
      `/workspaces/${encodeURIComponent(workspaceId)}/file-restore`,
      {
        method: "POST",
        headers: { "If-Match": `"${expectedVersion}"` },
        body: JSON.stringify({ path, version }),
      },
    ),

  listAcl: (workspaceId: string) =>
    request<WorkspacePathAclRule[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/file-acl`,
    ),

  setAcl: (
    workspaceId: string,
    rule: {
      path: string;
      read_role: WorkspacePathAclRole;
      write_role: WorkspacePathAclRole;
    },
  ) =>
    request<WorkspacePathAclRule>(
      `/workspaces/${encodeURIComponent(workspaceId)}/file-acl`,
      { method: "PUT", body: JSON.stringify(rule) },
    ),

  deleteAcl: (workspaceId: string, path: string) =>
    request<void>(
      `/workspaces/${encodeURIComponent(
        workspaceId,
      )}/file-acl?path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    ),
};
