import type { MiniAppLaunch } from "./types";

/**
 * A tool result the agent returned with the `app_card` UI hint.
 *
 * Shape mirrors the backend `_app_card` payload:
 * `{ octop_ui: { renderer: "app_card" }, data: { app_id, name, ... } }`.
 * The raw tool output is a JSON string (backend `_ok()` dumps it).
 */
export interface AppCardData extends MiniAppLaunch {
  description?: string;
  row_count?: number;
  has_html?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Parse an already-decoded payload; exposed for callers holding an object. */
export function appCardFromPayload(payload: unknown): AppCardData | null {
  const root = asRecord(payload);
  if (!root) {
    return null;
  }
  const ui = asRecord(root.octop_ui);
  if (ui?.renderer !== "app_card") {
    return null;
  }
  const data = asRecord(root.data);
  const appId = typeof data?.app_id === "string" ? data.app_id.trim() : "";
  if (!appId) {
    return null;
  }
  const name =
    typeof data?.name === "string" && data.name.trim()
      ? data.name.trim()
      : appId;
  return {
    app_id: appId,
    name,
    description:
      typeof data?.description === "string" ? data.description : undefined,
    row_count:
      typeof data?.row_count === "number" && Number.isFinite(data.row_count)
        ? data.row_count
        : undefined,
    has_html: typeof data?.has_html === "boolean" ? data.has_html : undefined,
    has_preview:
      typeof data?.has_preview === "boolean" ? data.has_preview : undefined,
  };
}

/** Parse a tool-result string; anything that is not an `app_card` is null. */
export function parseAppCard(result?: string | null): AppCardData | null {
  if (!result) {
    return null;
  }
  try {
    return appCardFromPayload(JSON.parse(result));
  } catch {
    return null;
  }
}
