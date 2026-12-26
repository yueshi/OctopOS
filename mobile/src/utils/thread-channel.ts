import type { ThreadSummary } from "../core/api/types";

/**
 * The mobile app talks to the server as the dashboard channel, so only those
 * threads are "App 渠道". Hide IM (WeChat etc.), CLI and MCP sessions from the
 * conversation lists. A missing field means an older payload — keep showing it.
 */
export function isAppChannelThread(thread: ThreadSummary): boolean {
  return thread.channel_type == null || thread.channel_type === "dashboard";
}
