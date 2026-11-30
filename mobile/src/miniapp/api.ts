import type { HttpClient } from "../core/api/http";
import type { AppDetail, AppSummary } from "./types";

export async function listApps(httpClient: HttpClient): Promise<AppSummary[]> {
  const response = await httpClient.get<{ apps: AppSummary[] }>("/api/apps");
  return response.apps ?? [];
}

export function getApp(httpClient: HttpClient, appId: string): Promise<AppDetail> {
  return httpClient.get(`/api/apps/${encodeURIComponent(appId)}`);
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
