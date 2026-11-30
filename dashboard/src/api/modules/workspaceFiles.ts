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
};
