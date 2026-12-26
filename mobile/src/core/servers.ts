/**
 * Multi-server / multi-account history — pure logic, storage-agnostic.
 *
 * The server URL is the server identity (normalized by the caller). The
 * account identity is the server-side userId in its string form so it also
 * works as a SecureStore key segment (`octop.acct.<userId>`).
 */

export interface SavedAccount {
  userId: string;
  username: string;
  displayName?: string | null;
  lastUsed: number;
}

export interface SavedServer {
  url: string;
  /** Reserved for user-edited notes; not surfaced in the UI yet. */
  label?: string;
  lastUsed: number;
  accounts: SavedAccount[];
}

export const MAX_SERVERS = 3;

function isSavedAccount(value: unknown): value is SavedAccount {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const row = value as SavedAccount;
  return (
    typeof row.userId === "string" &&
    typeof row.username === "string" &&
    typeof row.lastUsed === "number"
  );
}

function isSavedServer(value: unknown): value is SavedServer {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const row = value as SavedServer;
  return (
    typeof row.url === "string" &&
    typeof row.lastUsed === "number" &&
    Array.isArray(row.accounts)
  );
}

function normalizeServer(row: SavedServer): SavedServer {
  return {
    url: row.url,
    label: typeof row.label === "string" ? row.label : undefined,
    lastUsed: row.lastUsed,
    accounts: row.accounts.filter(isSavedAccount),
  };
}

export function parseServerList(raw: string | null): SavedServer[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(isSavedServer)
      .map(normalizeServer)
      .slice(0, MAX_SERVERS);
  } catch {
    return [];
  }
}

export function serializeServerList(list: SavedServer[]): string {
  return JSON.stringify(list.slice(0, MAX_SERVERS));
}

export function findServer(
  list: SavedServer[],
  url: string,
): SavedServer | undefined {
  return list.find((server) => server.url === url);
}

/** Upsert by URL (normalized by the caller), touch lastUsed, cap the list. */
export function upsertServer(
  list: SavedServer[],
  url: string,
  label?: string,
  now = Date.now(),
): SavedServer[] {
  const existing = findServer(list, url);
  const entry: SavedServer = existing
    ? { ...existing, url, label: label ?? existing.label, lastUsed: now }
    : { url, label, lastUsed: now, accounts: [] };
  return [entry, ...list.filter((server) => server.url !== url)].slice(
    0,
    MAX_SERVERS,
  );
}

/**
 * Upsert an account under a server and move that server to the front.
 * Unknown servers are left untouched (login records the server first).
 */
export function upsertAccount(
  list: SavedServer[],
  url: string,
  account: {
    userId: string;
    username: string;
    displayName?: string | null;
  },
  now = Date.now(),
): SavedServer[] {
  const server = findServer(list, url);
  if (!server) {
    return list;
  }
  const existing = server.accounts.find(
    (item) => item.userId === account.userId,
  );
  const nextAccount: SavedAccount = {
    userId: account.userId,
    username: account.username,
    displayName: account.displayName ?? existing?.displayName,
    lastUsed: now,
  };
  const nextServer: SavedServer = {
    ...server,
    lastUsed: now,
    accounts: [
      nextAccount,
      ...server.accounts.filter((item) => item.userId !== account.userId),
    ],
  };
  return [
    nextServer,
    ...list.filter((item) => item.url !== url),
  ].slice(0, MAX_SERVERS);
}

export function removeAccount(
  list: SavedServer[],
  url: string,
  userId: string,
): SavedServer[] {
  return list.map((server) =>
    server.url === url
      ? {
          ...server,
          accounts: server.accounts.filter(
            (account) => account.userId !== userId,
          ),
        }
      : server,
  );
}

export function removeServer(list: SavedServer[], url: string): SavedServer[] {
  return list.filter((server) => server.url !== url);
}
