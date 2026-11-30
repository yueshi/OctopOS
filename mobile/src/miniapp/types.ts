/** MiniApp payloads consumed by the mobile list/detail (S1). */

export type AppPermission = "view" | "edit_data" | "edit_structure";

/** Minimal payload needed to launch an app inside the chat overlay. */
export interface MiniAppLaunch {
  app_id: string;
  name: string;
  has_preview?: boolean;
}

export interface AppSummary {
  app_id: string;
  name: string;
  description: string;
  agent_id: string;
  agent_name: string;
  agent_owner_user_id: number | null;
  owner_user_id: number;
  owner_username: string;
  permission: AppPermission | string;
  row_count: number;
  has_preview: boolean;
  capabilities: string[];
  updated_at: number;
}

export interface AppTableSummary {
  table_key: string;
  label: string;
  row_count: number;
  is_main: boolean;
  columns?: AppColumnSummary[];
}

export interface AppColumnSummary {
  name: string;
  label?: string;
  type?: string;
}

export interface AppDetail extends AppSummary {
  columns: AppColumnSummary[];
  tables: AppTableSummary[];
  media_paths: string[];
}
