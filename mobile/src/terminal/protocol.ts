/** Pure helpers shared by the terminal screen, its WebView and Node tests. */

export interface ServerFrame {
  type: string;
  data?: string;
  message?: string;
  code?: number;
}

export interface PageFrame {
  source: "octop-terminal";
  type: "ready" | "connected" | "closed" | "exit" | "server-error";
  code?: number;
  reason?: string;
  message?: string;
}

/** `ws(s)://host/api/agents/{id}/terminal/ws?token=…&session_id=…` */
export function terminalWsUrl(
  baseUrl: string,
  agentId: string,
  token: string,
  sessionId: string,
): string {
  const http = new URL(baseUrl);
  const scheme = http.protocol === "https:" ? "wss" : "ws";
  const query = `token=${encodeURIComponent(token)}&session_id=${encodeURIComponent(sessionId)}`;
  return `${scheme}://${http.host}/api/agents/${encodeURIComponent(agentId)}/terminal/ws?${query}`;
}

export function parseServerFrame(raw: string): ServerFrame | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object") return null;
    const frame = value as Record<string, unknown>;
    if (typeof frame.type !== "string") return null;
    return {
      type: frame.type,
      data: typeof frame.data === "string" ? frame.data : undefined,
      message: typeof frame.message === "string" ? frame.message : undefined,
      code: typeof frame.code === "number" ? frame.code : undefined,
    };
  } catch {
    return null;
  }
}

export function parsePageFrame(raw: string): PageFrame | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object") return null;
    const frame = value as Record<string, unknown>;
    if (frame.source !== "octop-terminal" || typeof frame.type !== "string") {
      return null;
    }
    const allowed = new Set([
      "ready",
      "connected",
      "closed",
      "exit",
      "server-error",
    ]);
    if (!allowed.has(frame.type)) return null;
    return {
      source: "octop-terminal",
      type: frame.type as PageFrame["type"],
      code: typeof frame.code === "number" ? frame.code : undefined,
      reason: typeof frame.reason === "string" ? frame.reason : undefined,
      message: typeof frame.message === "string" ? frame.message : undefined,
    };
  } catch {
    return null;
  }
}

/** Auth / quota / lookup failures must not be retried. */
export function isFatalCloseCode(code: number): boolean {
  return [1011, 4001, 4003, 4029, 4033, 4404].includes(code);
}

export function reconnectDelayMs(attempt: number): number {
  return Math.min(15_000, 1_000 * 2 ** Math.max(0, attempt - 1));
}

/** Opaque server session id; only needs to be stable for one screen mount. */
export function newSessionId(
  now: number = Date.now(),
  random: () => number = Math.random,
): string {
  return `m${now.toString(36)}${Math.floor(random() * 1e9).toString(36)}`;
}
