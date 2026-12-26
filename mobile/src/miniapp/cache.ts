import type { AppDetail } from "./types";

/**
 * In-memory open cache for the MiniApp WebView host.
 *
 * Reopening an app from a conversation must not flash a blank screen, so the
 * last few apps' detail and HTML stay in memory for a short while.
 *
 * The HTML snapshot is the only part served without a round trip, and only
 * within {@link APP_CACHE_TTL_MS}. The detail (ACL permission + capability
 * manifest) is re-fetched on every open: page capabilities are enforced by the
 * host bridge, so a stale manifest could otherwise outlive an owner revoking
 * them. An access error drops the entry entirely (see `isAppAccessLost`).
 */
export const APP_CACHE_TTL_MS = 5 * 60_000;

const MAX_ENTRIES = 8;

export interface CachedApp {
  detail?: AppDetail;
  html?: string;
  /** Last successful write (any field); drives the LRU order. */
  at: number;
  /** When the HTML snapshot was fetched; drives the HTML TTL. */
  htmlAt?: number;
}

const entries = new Map<string, CachedApp>();

/** Read and bump the app to the most-recently-used slot. */
export function readAppCache(appId: string): CachedApp | undefined {
  const entry = entries.get(appId);
  if (!entry) {
    return undefined;
  }
  entries.delete(appId);
  entries.set(appId, entry);
  return entry;
}

export function writeAppCache(
  appId: string,
  patch: { detail?: AppDetail; html?: string; at?: number },
): void {
  const previous = entries.get(appId);
  const at = patch.at ?? Date.now();
  const entry: CachedApp = {
    detail: patch.detail ?? previous?.detail,
    html: patch.html ?? previous?.html,
    at,
    htmlAt:
      patch.html !== undefined ? at : (previous?.htmlAt ?? previous?.at),
  };
  entries.delete(appId);
  entries.set(appId, entry);
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    entries.delete(oldest);
  }
}

export function deleteAppCache(appId: string): void {
  entries.delete(appId);
}

export function appCacheIsFresh(
  entry: CachedApp | undefined,
  now = Date.now(),
  ttl = APP_CACHE_TTL_MS,
): boolean {
  if (!entry) {
    return false;
  }
  const fetchedAt = entry.htmlAt ?? entry.at;
  return now - fetchedAt <= ttl;
}

/** Test helper: drop every entry between cases. */
export function clearAppCache(): void {
  entries.clear();
}
