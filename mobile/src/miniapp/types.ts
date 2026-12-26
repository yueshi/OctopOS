/** MiniApp payloads consumed by the mobile list/detail (S1). */

export type AppPermission =
  | "view"
  | "participate"
  | "edit_data"
  | "edit_structure";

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

// ---------------------------------------------------------------------------
// Owner-visible integration info (`/api/apps/{id}/…` sub-resources)
// ---------------------------------------------------------------------------

export interface AppServiceSummary {
  service_id: string;
  name: string;
  provider: string;
  enabled: boolean;
  mode?: string;
  read_tools?: { name: string }[];
  write_tools?: { name: string }[];
}

export interface AppBindingSummary {
  binding_id: string;
  provider: string;
  service_id: string;
  enabled: boolean;
  builtin: boolean;
}

export interface AppEventSummary {
  event_id: string;
  event_type: string;
  source: string;
  summary: string;
  created_at: number;
  acknowledged_at?: number | null;
}

export interface AppWebhookSummary {
  webhook_id: string;
  name: string;
  url: string;
  event_types: string[];
  enabled: boolean;
}

export interface AppIngressSummary {
  ingress_id: string;
  name: string;
  mode: string;
  event_type: string;
  enabled: boolean;
}

export interface AppScheduleSummary {
  schedule_id: string;
  action: string;
  interval_seconds: number;
  last_run_at: number | null;
  last_status: string;
  enabled: boolean;
}
