import { request } from "../request";

export interface WorkspacePack {
  format: string;
  exported_at: number;
  workspace: { workspace_id: string; name: string };
  ontology: { version: number; definition: Record<string, unknown> } | null;
  entities: Record<string, unknown>[];
  links: Record<string, unknown>[];
  memory: Record<string, unknown>[];
  files: Record<string, unknown>[];
}

export interface PackImportResult {
  format: string;
  dry_run: boolean;
  entities_created: number;
  entities_would_import: number;
  skipped: number;
  errors: Record<string, unknown>[];
  files_manifest: number;
  note: string;
}

export const workspacePackApi = {
  export: (workspaceId: string) =>
    request<WorkspacePack>(
      `/workspaces/${encodeURIComponent(workspaceId)}/pack`,
    ),
  import: (workspaceId: string, pack: WorkspacePack, dryRun: boolean) =>
    request<PackImportResult>(
      `/workspaces/${encodeURIComponent(workspaceId)}/pack/import`,
      {
        method: "POST",
        body: JSON.stringify({ pack, dry_run: dryRun }),
      },
    ),
};
