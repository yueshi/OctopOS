import type { HttpClient } from "../core/api/http";
import type {
  AppBindingSummary,
  AppDetail,
  AppEventSummary,
  AppIngressSummary,
  AppScheduleSummary,
  AppServiceSummary,
  AppSummary,
  AppWebhookSummary,
} from "./types";

export async function listApps(httpClient: HttpClient): Promise<AppSummary[]> {
  const response = await httpClient.get<{ apps: AppSummary[] }>("/api/apps");
  return response.apps ?? [];
}

export function getApp(httpClient: HttpClient, appId: string): Promise<AppDetail> {
  return httpClient.get(`/api/apps/${encodeURIComponent(appId)}`);
}

// ---------------------------------------------------------------------------
// Owner-visible integration sub-resources (read-only on mobile)
// ---------------------------------------------------------------------------

const appPath = (appId: string) => `/api/apps/${encodeURIComponent(appId)}`;

export async function listAppServices(
  httpClient: HttpClient,
  appId: string,
): Promise<AppServiceSummary[]> {
  const response = await httpClient.get<{ services: AppServiceSummary[] }>(
    `${appPath(appId)}/services`,
  );
  return response.services ?? [];
}

export async function listAppBindings(
  httpClient: HttpClient,
  appId: string,
): Promise<AppBindingSummary[]> {
  const response = await httpClient.get<{ bindings: AppBindingSummary[] }>(
    `${appPath(appId)}/bindings`,
  );
  return response.bindings ?? [];
}

export async function listAppEvents(
  httpClient: HttpClient,
  appId: string,
  limit = 20,
): Promise<AppEventSummary[]> {
  const response = await httpClient.get<{ events: AppEventSummary[] }>(
    `${appPath(appId)}/events?limit=${limit}`,
  );
  return response.events ?? [];
}

export function listAppWebhooks(
  httpClient: HttpClient,
  appId: string,
): Promise<AppWebhookSummary[]> {
  return httpClient.get(`${appPath(appId)}/webhooks`);
}

export function listAppIngress(
  httpClient: HttpClient,
  appId: string,
): Promise<AppIngressSummary[]> {
  return httpClient.get(`${appPath(appId)}/ingress`);
}

export async function listAppSchedules(
  httpClient: HttpClient,
  appId: string,
): Promise<AppScheduleSummary[]> {
  const response = await httpClient.get<{ schedules: AppScheduleSummary[] }>(
    `${appPath(appId)}/schedules`,
  );
  return response.schedules ?? [];
}

/**
 * Whether a failed app request means the caller may no longer use the app.
 *
 * 401/403/404 invalidates the open cache: a removed member or deleted app must
 * not keep rendering a page snapshot the server would now refuse.
 */
export function isAppAccessLost(error: unknown): boolean {
  const status =
    error && typeof error === "object"
      ? (error as { status?: unknown }).status
      : undefined;
  return status === 401 || status === 403 || status === 404;
}

/** MiniApps mentioned by app_card tool results in one conversation. */
export async function listThreadApps(
  httpClient: HttpClient,
  agentId: string,
  threadId: string,
): Promise<AppSummary[]> {
  const query = new URLSearchParams({
    agent_id: agentId,
    thread_id: threadId,
  });
  const response = await httpClient.get<{ apps: AppSummary[] }>(
    `/api/apps/in-thread?${query.toString()}`,
  );
  return response.apps ?? [];
}

/** Single-file app HTML. The API needs the JWT; render it in the sandbox. */
export async function fetchAppHtml(
  httpClient: HttpClient,
  appId: string,
): Promise<string> {
  const response = await httpClient.requestRaw(
    `/api/apps/${encodeURIComponent(appId)}/html`,
  );
  return await response.text();
}

/** Preview SVG as text; the endpoint needs the JWT (unlike a plain <Image>). */
export async function fetchPreviewSvg(
  httpClient: HttpClient,
  appId: string,
): Promise<string | null> {
  const response = await httpClient.requestRaw(
    `/api/apps/${encodeURIComponent(appId)}/preview`,
  );
  const svg = await response.text();
  return svg.trim() ? svg : null;
}
