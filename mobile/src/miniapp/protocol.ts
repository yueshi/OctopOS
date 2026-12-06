/**
 * Parsing/validation for everything a WebView page can send to RN.
 *
 * The real-device spike confirmed that `window.ReactNativeWebView` is reachable
 * from inside the sandboxed iframe, so a page can post messages directly to the
 * host, not just through the wrapper. Treat every message as untrusted: cap
 * its size, require the envelope shape, and let the bridge enforce the method
 * allowlist. Kept dependency-free so the rules are unit-testable.
 */

export const MAX_MESSAGE_CHARS = 2_000_000;

export type HostMessage =
  | { kind: "host"; type: string }
  | { kind: "console"; level: string; text: string }
  | {
      kind: "violation";
      violationKind: string;
      directive: string;
      blockedURI: string;
    }
  | {
      kind: "request";
      id: number;
      method: string;
      params: Record<string, unknown>;
    };

export function parseHostMessage(raw: unknown): HostMessage | null {
  if (typeof raw !== "string" || raw.length > MAX_MESSAGE_CHARS) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const record = data as Record<string, unknown>;

  if (record.source === "octop-app-host") {
    return {
      kind: "host",
      type: typeof record.type === "string" ? record.type : "",
    };
  }
  if (record.source !== "octop-app") {
    return null;
  }
  if (record.type === "console") {
    return {
      kind: "console",
      level: typeof record.level === "string" ? record.level : "log",
      text: typeof record.text === "string" ? record.text : "",
    };
  }
  if (record.type === "violation") {
    return {
      kind: "violation",
      violationKind:
        typeof record.kind === "string" ? record.kind : "csp_violation",
      directive: typeof record.directive === "string" ? record.directive : "",
      blockedURI:
        typeof record.blockedURI === "string" ? record.blockedURI : "",
    };
  }
  if (record.type !== "request") {
    return null;
  }
  if (typeof record.id !== "number") {
    return null;
  }
  if (typeof record.method !== "string" || !record.method) {
    return null;
  }
  const params = record.params;
  return {
    kind: "request",
    id: record.id,
    method: record.method,
    params:
      params && typeof params === "object" && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : {},
  };
}
