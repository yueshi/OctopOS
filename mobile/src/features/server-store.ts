/**
 * Persistence for the multi-server / multi-account list.
 *
 * Metadata (URLs, usernames) lives in AsyncStorage; per-account JWTs live in
 * SecureStore. Evicting a server (MAX_SERVERS cap) also deletes its tokens.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  MAX_SERVERS,
  parseServerList,
  removeAccount,
  removeServer,
  serializeServerList,
  upsertAccount,
  upsertServer,
  type SavedServer,
} from "../core/servers";
import { storage } from "./secure-storage";

const SERVERS_KEY = "octop.servers.v1";

const accountTokenKey = (userId: string) => `octop.acct.${userId}`;

export function getAccountToken(userId: string): Promise<string | null> {
  return storage.get(accountTokenKey(userId));
}

export function setAccountToken(userId: string, token: string): Promise<void> {
  return storage.set(accountTokenKey(userId), token);
}

export async function deleteAccountToken(userId: string): Promise<void> {
  try {
    await storage.delete(accountTokenKey(userId));
  } catch {
    // Keychain/keystore unavailable — nothing to clean.
  }
}

export async function loadServers(): Promise<SavedServer[]> {
  try {
    return parseServerList(await AsyncStorage.getItem(SERVERS_KEY));
  } catch {
    return [];
  }
}

/** Persist the list and drop tokens for every server it lost. */
async function persist(
  previous: SavedServer[],
  next: SavedServer[],
): Promise<void> {
  const keep = new Set(next.map((server) => server.url));
  await Promise.all(
    previous
      .filter((server) => !keep.has(server.url))
      .flatMap((server) =>
        server.accounts.map((account) => deleteAccountToken(account.userId)),
      ),
  );
  await AsyncStorage.setItem(SERVERS_KEY, serializeServerList(next));
}

export interface RecordLoginInput {
  url: string;
  userId: string;
  username: string;
  displayName?: string | null;
  token: string;
}

/**
 * Persist a successful login/switch: upsert the server + account, store the
 * account token, and evict the least-recently-used server past the cap.
 */
export async function recordLogin(
  input: RecordLoginInput,
): Promise<SavedServer[]> {
  const previous = await loadServers();
  let next = upsertServer(previous, input.url);
  next = upsertAccount(next, input.url, {
    userId: input.userId,
    username: input.username,
    displayName: input.displayName,
  });
  await setAccountToken(input.userId, input.token);
  await persist(previous, next);
  return next;
}

export async function forgetServer(url: string): Promise<SavedServer[]> {
  const previous = await loadServers();
  const next = removeServer(previous, url);
  await persist(previous, next);
  return next;
}

export async function forgetAccount(
  url: string,
  userId: string,
): Promise<SavedServer[]> {
  const previous = await loadServers();
  const next = removeAccount(previous, url, userId);
  await deleteAccountToken(userId);
  await persist(previous, next);
  return next;
}

export { MAX_SERVERS };
