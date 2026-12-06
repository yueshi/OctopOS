export type AppEventFrame = {
  type: "app_event";
  app_id: string;
  event_id: string;
  event_type: string;
  summary: string;
};

/**
 * Parse the `app_event` frame pushed by the events worker. The dashboard
 * forwards the parsed result to the matching MiniApp iframe; malformed frames
 * are ignored rather than surfaced as UI errors.
 */
export function parseAppEventFrame(raw: unknown): AppEventFrame | null {
  if (raw === null || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type !== "app_event") return null;
  const appId = typeof obj.app_id === "string" ? obj.app_id.trim() : "";
  const eventId = typeof obj.event_id === "string" ? obj.event_id.trim() : "";
  const eventType =
    typeof obj.event_type === "string" ? obj.event_type.trim() : "";
  const summary = typeof obj.summary === "string" ? obj.summary : "";
  if (!appId || !eventId || !eventType) return null;
  return {
    type: "app_event",
    app_id: appId,
    event_id: eventId,
    event_type: eventType,
    summary,
  };
}
