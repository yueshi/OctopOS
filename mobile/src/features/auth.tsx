import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Constants from "expo-constants";

import { AgentsApi } from "../core/api/agents";
import { AuthApi, isMfaChallenge } from "../core/api/auth";
import { OctopApiError } from "../core/api/errors";
import { HttpClient } from "../core/api/http";
import type { AgentSummary, OctopUser } from "../core/api/types";
import { normalizeBaseUrl } from "../core/api/urls";
import {
  deleteAccountToken,
  getAccountToken,
  recordLogin,
  setAccountToken,
} from "./server-store";
import { storage, StorageKeys } from "./secure-storage";

/** Shown in server logs; keep in sync with app.json `expo.version`. */
const CLIENT_VERSION = Constants.expoConfig?.version ?? "0.1.0";

export interface LoginInput {
  baseUrl: string;
  username: string;
  password: string;
}

export interface InviteInput {
  baseUrl: string;
  code: string;
  username: string;
  password: string;
  displayName?: string;
}

/** What a successful sign-in hands back, for post-login navigation probes. */
export interface LoginOutcome {
  user: OctopUser;
  accessToken: string;
  baseUrl: string;
}

/**
 * Result of a saved-account switch.
 * ``expired`` means the stored token was rejected and has been deleted.
 */
export type SwitchAccountResult = "ok" | "missing" | "expired";

interface AuthContextValue {
  ready: boolean;
  baseUrl: string | null;
  token: string | null;
  user: OctopUser | null;
  sessionExpired: boolean;
  httpClient: HttpClient;
  sessionGeneration: number;
  /** Cache scope for per-server/user data: ``baseUrl|userId``. */
  sessionScope: string;
  login: (input: LoginInput) => Promise<LoginOutcome>;
  redeemInvite: (input: InviteInput) => Promise<LoginOutcome>;
  switchAccount: (
    baseUrl: string,
    userId: string,
  ) => Promise<SwitchAccountResult>;
  logout: () => Promise<void>;
  dropSession: () => void;
  clearSessionExpired: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Fallback for a temp client used before a session exists. */
const NOOP = () => undefined;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<OctopUser | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionGeneration, setSessionGeneration] = useState(0);

  // The token is read inside async request paths; keeping it in a ref keeps the
  // HttpClient identity stable across sliding renewals.
  const tokenRef = useRef<string | null>(null);
  // Identity of the active saved account, so renewals hit the right token key.
  const accountRef = useRef<{ userId: string } | null>(null);

  const dropSession = useCallback(() => {
    const hadSession = tokenRef.current !== null;
    const account = accountRef.current;
    accountRef.current = null;
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    if (hadSession) {
      setSessionExpired(true);
    }
    setSessionGeneration((value) => value + 1);
    void storage.delete(StorageKeys.accessToken);
    if (account) {
      void deleteAccountToken(account.userId);
    }
  }, []);

  const clearSessionExpired = useCallback(() => setSessionExpired(false), []);

  const persistRenewedToken = useCallback(async (value: string) => {
    tokenRef.current = value;
    setToken(value);
    await storage.set(StorageKeys.accessToken, value);
    const account = accountRef.current;
    if (account) {
      await setAccountToken(account.userId, value).catch(() => undefined);
    }
  }, []);

  const httpClient = useMemo(
    () =>
      new HttpClient({
        baseUrl: baseUrl ?? "http://localhost",
        clientVersion: CLIENT_VERSION,
        getToken: async () => tokenRef.current,
        onTokenRenewed: persistRenewedToken,
        onUnauthorized: dropSession,
      }),
    [baseUrl, persistRenewedToken, dropSession],
  );

  const applySession = useCallback(
    async (nextBaseUrl: string, nextToken: string, nextUser: OctopUser) => {
      const userId = String(nextUser.id);
      accountRef.current = { userId };
      tokenRef.current = nextToken;
      setBaseUrl(nextBaseUrl);
      setToken(nextToken);
      setUser(nextUser);
      setSessionExpired(false);
      setSessionGeneration((value) => value + 1);
      await Promise.all([
        storage.set(StorageKeys.baseUrl, nextBaseUrl),
        storage.set(StorageKeys.accessToken, nextToken),
      ]);
      // Persistence failures must not block sign-in (risk: storage desync).
      void recordLogin({
        url: nextBaseUrl,
        userId,
        username: nextUser.username,
        displayName: nextUser.display_name,
        token: nextToken,
      }).catch(() => undefined);
    },
    [],
  );

  // Restore a persisted session, then validate the token against the server.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let storedBaseUrl: string | null = null;
      let storedToken: string | null = null;
      try {
        [storedBaseUrl, storedToken] = await Promise.all([
          storage.get(StorageKeys.baseUrl),
          storage.get(StorageKeys.accessToken),
        ]);
      } catch {
        // Keychain/keystore unavailable — fall through to the login gate.
      }
      if (cancelled) {
        return;
      }
      if (storedBaseUrl) {
        setBaseUrl(storedBaseUrl);
      }
      if (!storedBaseUrl || !storedToken) {
        setReady(true);
        return;
      }

      tokenRef.current = storedToken;
      const client = new HttpClient({
        baseUrl: storedBaseUrl,
        clientVersion: CLIENT_VERSION,
        getToken: async () => tokenRef.current,
        onTokenRenewed: persistRenewedToken,
        onUnauthorized: () => {
          tokenRef.current = null;
          void storage.delete(StorageKeys.accessToken);
        },
      });
      try {
        const me = await new AuthApi(client).me();
        if (!cancelled) {
          // A sliding renewal during the validation wins over the stored token.
          const latest = tokenRef.current ?? storedToken;
          accountRef.current = { userId: String(me.id) };
          setToken(latest);
          setUser(me);
          // Migrate the restored single session into a saved account.
          void recordLogin({
            url: storedBaseUrl,
            userId: String(me.id),
            username: me.username,
            displayName: me.display_name,
            token: latest,
          }).catch(() => undefined);
        }
      } catch {
        // Auth failures clear the token above; network failures keep it for a
        // later retry but still land on the login gate for this launch.
      } finally {
        if (!cancelled) {
          setReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [persistRenewedToken]);

  const login = useCallback(
    async (input: LoginInput) => {
      const nextBaseUrl = normalizeBaseUrl(input.baseUrl);
      const client = new HttpClient({
        baseUrl: nextBaseUrl,
        clientVersion: CLIENT_VERSION,
        getToken: async () => null,
        onTokenRenewed: persistRenewedToken,
        // A wrong password is not an expired session.
        onUnauthorized: NOOP,
      });
      const result = await new AuthApi(client).login(
        input.username.trim(),
        input.password,
      );
      if (isMfaChallenge(result)) {
        throw new Error("该实例启用了 MFA，本版 App 暂不支持，请先在 Web 端处理");
      }
      await applySession(nextBaseUrl, result.access_token, result.user);
      console.log("[auth] login ok", result.user.username);
      return {
        user: result.user,
        accessToken: result.access_token,
        baseUrl: nextBaseUrl,
      };
    },
    [applySession, persistRenewedToken],
  );

  const redeemInvite = useCallback(
    async (input: InviteInput) => {
      const nextBaseUrl = normalizeBaseUrl(input.baseUrl);
      const client = new HttpClient({
        baseUrl: nextBaseUrl,
        clientVersion: CLIENT_VERSION,
        getToken: async () => null,
        onTokenRenewed: persistRenewedToken,
        onUnauthorized: NOOP,
      });
      const result = await client.post<{
        access_token: string;
        user: OctopUser;
      }>(
        "/api/auth/invite/redeem",
        {
          code: input.code.trim(),
          username: input.username.trim(),
          password: input.password,
          display_name: input.displayName?.trim() || null,
        },
        { anonymous: true },
      );
      await applySession(nextBaseUrl, result.access_token, result.user);
      console.log("[auth] invite ok", result.user.username);
      return {
        user: result.user,
        accessToken: result.access_token,
        baseUrl: nextBaseUrl,
      };
    },
    [applySession, persistRenewedToken],
  );

  const logout = useCallback(async () => {
    try {
      await new AuthApi(httpClient).logout();
    } catch {
      // Stateless JWT: local sign-out still succeeds if the call fails.
    }
    const account = accountRef.current;
    accountRef.current = null;
    await storage.delete(StorageKeys.accessToken);
    if (account) {
      await deleteAccountToken(account.userId);
    }
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    setSessionExpired(false);
    setSessionGeneration((value) => value + 1);
  }, [httpClient]);

  const switchAccount = useCallback(
    async (
      nextBaseUrl: string,
      userId: string,
    ): Promise<SwitchAccountResult> => {
      const normalized = normalizeBaseUrl(nextBaseUrl);
      const stored = await getAccountToken(userId);
      if (!stored) {
        return "missing";
      }
      // Temp client: a 401 must never drop the current session, and a renewed
      // token belongs to the target account, not the active one.
      let current = stored;
      const client = new HttpClient({
        baseUrl: normalized,
        clientVersion: CLIENT_VERSION,
        getToken: async () => current,
        onTokenRenewed: async (renewed) => {
          current = renewed;
          await setAccountToken(userId, renewed).catch(() => undefined);
        },
        onUnauthorized: () => {
          void deleteAccountToken(userId);
        },
      });
      let me: OctopUser;
      try {
        me = await new AuthApi(client).me();
      } catch (error) {
        if (error instanceof OctopApiError && error.isAuthFailure) {
          return "expired";
        }
        throw error;
      }
      if (String(me.id) !== userId) {
        // Stale metadata (e.g. the server database was reset).
        void deleteAccountToken(userId);
        return "expired";
      }
      await applySession(normalized, current, me);
      return "ok";
    },
    [applySession],
  );

  const sessionScope = useMemo(
    () => `${baseUrl ?? ""}|${user ? String(user.id) : "anon"}`,
    [baseUrl, user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      ready,
      baseUrl,
      token,
      user,
      sessionExpired,
      httpClient,
      sessionGeneration,
      sessionScope,
      login,
      redeemInvite,
      switchAccount,
      logout,
      dropSession,
      clearSessionExpired,
    }),
    [
      ready,
      baseUrl,
      token,
      user,
      sessionExpired,
      httpClient,
      sessionGeneration,
      sessionScope,
      login,
      redeemInvite,
      switchAccount,
      logout,
      dropSession,
      clearSessionExpired,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return value;
}

export function useAgents(): () => Promise<AgentSummary[]> {
  const { httpClient } = useAuth();
  return useCallback(() => new AgentsApi(httpClient).list("mine"), [httpClient]);
}

export function loginErrorMessage(error: unknown): string {
  if (error instanceof OctopApiError) {
    if (error.isSetupRequired) {
      return "实例尚未初始化，请先在电脑上完成初始化";
    }
    if (error.status === 0) {
      return `无法连接服务器：${error.message}`;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
