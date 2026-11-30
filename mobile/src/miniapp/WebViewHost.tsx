import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  WebViewMessageEvent,
  WebViewNavigation,
} from "react-native-webview";

import { loginErrorMessage, useAuth } from "../features/auth";
import { AppIcon } from "./AppIcon";
import { fetchAppHtml, getApp, isAppAccessLost } from "./api";
import {
  appCacheIsFresh,
  deleteAppCache,
  readAppCache,
  writeAppCache,
} from "./cache";
import { handleBridgeRequest } from "./hostBridge";
import { parseHostMessage } from "./protocol";
import type { AppDetail, MiniAppLaunch } from "./types";
import { buildAppCsp, buildWrapperCsp } from "./vendor/appCsp";
import { buildSrcDoc } from "./vendor/sdk";
import { WebView, type WebViewHandle } from "./webview";
import { buildWrapperDocRn } from "./vendor/wrapperRn";
import { color, radius } from "../theme";

const CHROME_HEIGHT = 44;

/**
 * Custom-navigation mode: the MiniApp page owns its header, so reserve a
 * fixed strip for the floating back button + capsule. The native chrome is
 * transparent and overlays this strip.
 */
const CHROME_INSET_CSS = `<style id="octop-chrome-inset">:root{--octop-chrome-height:${CHROME_HEIGHT}px}body{padding-top:var(--octop-chrome-height) !important}</style>`;

function withChromeInset(html: string): string {
  if (html.indexOf('id="octop-chrome-inset"') !== -1) {
    return html;
  }
  const head = /<head[^>]*>/i.exec(html);
  if (!head) {
    return CHROME_INSET_CSS + html;
  }
  const at = head.index + head[0].length;
  return html.slice(0, at) + CHROME_INSET_CSS + html.slice(at);
}

/** Dev-only: forward page console + uncaught errors to Metro via the wrapper. */
const DEBUG_CONSOLE = `<script id="octop-debug-console">(function(){
  function send(level, args){
    try {
      parent.postMessage({
        source: "octop-app",
        type: "console",
        level: level,
        text: Array.prototype.map.call(args, function(v){
          try { return typeof v === "string" ? v : JSON.stringify(v); }
          catch (e) { return String(v); }
        }).join(" ")
      }, "*");
    } catch (e) {}
  }
  ["log","warn","error"].forEach(function(level){
    var original = console[level];
    console[level] = function(){
      send(level, arguments);
      if (original) return original.apply(console, arguments);
    };
  });
  window.addEventListener("error", function(event){
    send("error", [event.message || "script error"]);
  });
  window.addEventListener("unhandledrejection", function(event){
    send("error", ["unhandled rejection: " + String(event.reason)]);
  });
})();</script>`;

function withDebugConsole(html: string): string {
  if (html.indexOf('id="octop-debug-console"') !== -1) {
    return html;
  }
  const head = /<head[^>]*>/i.exec(html);
  if (!head) {
    return DEBUG_CONSOLE + html;
  }
  const at = head.index + head[0].length;
  return html.slice(0, at) + DEBUG_CONSOLE + html.slice(at);
}

export function WebViewHost({
  appId,
  appName,
  initialApp,
  onInfo,
  onClose,
}: {
  appId: string;
  appName?: string;
  /** Known launch info, used for the loading skeleton. */
  initialApp?: MiniAppLaunch;
  onInfo?: () => void;
  /** Provided by the in-chat overlay; falls back to router navigation. */
  onClose?: () => void;
}) {
  const { baseUrl, user, httpClient } = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Scope the cache to the signed-in user so an account switch cannot show a
  // previous user's app page from memory.
  const cacheKey = `${user?.id ?? "anon"}:${appId}`;

  // Read once: reopening a cached app renders the page immediately instead of
  // flashing the loading skeleton.
  const [initialCache] = useState(() => readAppCache(cacheKey));
  const [detail, setDetail] = useState<AppDetail | null>(
    initialCache?.detail ?? null,
  );
  const [html, setHtml] = useState<string | null>(initialCache?.html ?? null);
  const [loading, setLoading] = useState(
    !(initialCache?.detail && initialCache?.html),
  );
  const [error, setError] = useState<string | null>(null);
  const [escaped, setEscaped] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

  const webRef = useRef<WebViewHandle>(null);
  const canGoBack = useRef(false);

  useEffect(() => {
    if (!baseUrl || !user) {
      return;
    }
    let cancelled = false;
    setMenuOpen(false);
    setEscaped(false);

    const cached = readAppCache(cacheKey);
    const hasCachedPage = Boolean(cached?.detail && cached?.html);
    // The HTML snapshot may be reused inside the TTL; an explicit reload or a
    // missing/stale snapshot refetches it.
    const needHtml = !hasCachedPage || reloadKey > 0 || !appCacheIsFresh(cached);
    const showSkeleton = !hasCachedPage;
    if (showSkeleton) {
      setLoading(true);
    }
    setError(null);

    void (async () => {
      // Always refresh the detail: it carries the caller's permission and the
      // page capability manifest, which the host bridge enforces locally.
      // Skipping it would let a revoked capability outlive the dashboard change.
      try {
        const app = await getApp(httpClient, appId);
        if (cancelled) {
          return;
        }
        writeAppCache(cacheKey, { detail: app });
        setDetail(app);
      } catch (err) {
        if (cancelled) {
          return;
        }
        if (isAppAccessLost(err)) {
          // Removed member / deleted app: the cached page must go with it.
          deleteAppCache(cacheKey);
          setDetail(null);
          setHtml(null);
          setError(loginErrorMessage(err));
          setLoading(false);
          return;
        }
        console.log("[webview] detail refresh failed", appId, err);
        if (showSkeleton) {
          setError(loginErrorMessage(err));
          setLoading(false);
          return;
        }
        // Cached page + network hiccup: keep showing it.
      }

      if (!needHtml) {
        setLoading(false);
        return;
      }
      try {
        const page = await fetchAppHtml(httpClient, appId);
        if (cancelled) {
          return;
        }
        if (!page.trim()) {
          throw new Error("这个 MiniApp 还没有生成页面");
        }
        writeAppCache(cacheKey, { html: page });
        // Keep the WebView document stable when the bytes did not change.
        setHtml((previous) => (previous === page ? previous : page));
      } catch (err) {
        if (!cancelled) {
          console.log("[webview] html load failed", appId, err);
          if (isAppAccessLost(err)) {
            deleteAppCache(cacheKey);
            setDetail(null);
            setHtml(null);
            setError(loginErrorMessage(err));
          } else if (showSkeleton) {
            setError(loginErrorMessage(err));
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [appId, baseUrl, cacheKey, user, httpClient, reloadKey]);

  const mediaPaths = detail?.media_paths ?? [];
  const mediaKey = mediaPaths.join("\u0000");
  const wrapperDoc = useMemo(() => {
    if (!html || !baseUrl) {
      return null;
    }
    const preparedHtml = __DEV__
      ? withDebugConsole(withChromeInset(html))
      : withChromeInset(html);
    const appDoc = buildSrcDoc(preparedHtml, {
      csp: buildAppCsp(mediaPaths, baseUrl),
    });
    return buildWrapperDocRn(
      appDoc,
      buildWrapperCsp(mediaPaths, baseUrl),
    );
    // A detail refresh usually only changes row counts; the document depends
    // on the media allowlist, so keep `source` stable across those refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, baseUrl, mediaKey]);
  // react-native-webview's Android manager reloads whenever the `source` prop
  // is a new object reference. Reuse one object or every re-render (detail
  // refresh, menu toggle) restarts the page and loses its state.
  const webSource = useMemo(
    () => (wrapperDoc && baseUrl ? { html: wrapperDoc, baseUrl } : null),
    [wrapperDoc, baseUrl],
  );

  const reportViolation = useCallback(
    (kind: string, directive: string, blockedURI: string) => {
      void httpClient
        .post(`/api/apps/${encodeURIComponent(appId)}/security-events`, {
          kind,
          directive,
          blocked_uri: blockedURI.split(/[?#]/)[0].slice(0, 200),
          disposition: "enforce",
        })
        .catch(() => undefined);
    },
    [appId, httpClient],
  );

  const reply = useCallback(
    (id: number, payload: Record<string, unknown>) => {
      const message = { source: "octop-app-host", id, ...payload };
      webRef.current?.injectJavaScript(
        `window.__octopDeliver(${JSON.stringify(message)}); true;`,
      );
    },
    [],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const message = parseHostMessage(event.nativeEvent.data);
      if (!message) {
        return;
      }
      if (message.kind === "host") {
        if (message.type === "ready") {
          console.log("[webview] ready", appId);
        } else if (message.type === "escaped") {
          console.log("[webview] escaped", appId);
          setEscaped(true);
          reportViolation("sandbox_integrity", "sandbox-integrity", "");
        }
        return;
      }
      if (message.kind === "console") {
        console.log("[webview console]", message.level, message.text);
        return;
      }
      if (message.kind === "violation") {
        reportViolation(
          message.violationKind,
          message.directive,
          message.blockedURI,
        );
        return;
      }
      if (!detail) {
        return;
      }

      console.log("[webview] request", message.method);
      void handleBridgeRequest({
        httpClient,
        detail,
        method: message.method,
        params: message.params,
      })
        .then((result) => reply(message.id, { ok: true, data: result }))
        .catch((err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err);
          console.log("[webview] error", message.method, reason);
          reply(message.id, { ok: false, error: reason });
        });
    },
    [detail, httpClient, reply, reportViolation],
  );

  const onShouldStartLoadWithRequest = useCallback(
    (request: WebViewNavigation) => {
      const allowed =
        request.url === "about:blank" ||
        (!!baseUrl && request.url.startsWith(baseUrl));
      if (!allowed) {
        setEscaped(true);
        reportViolation("sandbox_integrity", "sandbox-integrity", request.url);
      }
      return allowed;
    },
    [baseUrl, reportViolation],
  );

  const closeMiniApp = useCallback(() => {
    setMenuOpen(false);
    if (onClose) {
      onClose();
      return;
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/miniapp");
    }
  }, [onClose, router]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        if (menuOpen) {
          setMenuOpen(false);
          return true;
        }
        if (canGoBack.current && webRef.current) {
          webRef.current.goBack();
          return true;
        }
        // First page: let the navigator pop this screen (close the MiniApp).
        return false;
      },
    );
    return () => subscription.remove();
  }, [menuOpen]);

  const goBack = () => {
    setMenuOpen(false);
    if (canGoBack.current && webRef.current) {
      webRef.current.goBack();
      return;
    }
    closeMiniApp();
  };

  const title = detail?.name || appName || initialApp?.name || "MiniApp";
  const loadingApp = detail ??
    initialApp ?? { app_id: appId, name: title, has_preview: false };

  return (
    <View style={styles.root}>
      {loading ? (
        <View style={styles.center}>
          <AppIcon
            app={loadingApp}
            httpClient={httpClient}
            scopeKey={String(user?.id ?? "anon")}
            size={64}
          />
          <Text style={styles.loadingName} numberOfLines={1}>
            {title}
          </Text>
          <ActivityIndicator color={color.teal} style={styles.loadingSpinner} />
          <Text style={styles.loadingHint}>正在打开小程序…</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
          <Pressable
            style={styles.retry}
            onPress={() => setReloadKey((value) => value + 1)}
          >
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : escaped ? (
        <View style={styles.center}>
          <Text style={styles.error}>
            这个 MiniApp 尝试离开沙箱，已被拦截。
          </Text>
          <Pressable
            style={styles.retry}
            onPress={() => setReloadKey((value) => value + 1)}
          >
            <Text style={styles.retryText}>重新打开</Text>
          </Pressable>
        </View>
      ) : webSource && baseUrl ? (
        <WebView
          key={reloadKey}
          ref={webRef}
          source={webSource}
          originWhitelist={["about:blank", baseUrl]}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
          onNavigationStateChange={(nav) => {
            canGoBack.current = nav.canGoBack;
          }}
          javaScriptEnabled
          domStorageEnabled={false}
          allowFileAccess={false}
          allowUniversalAccessFromFileURLs={false}
          mixedContentMode="never"
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          webviewDebuggingEnabled={__DEV__}
          style={styles.webview}
        />
      ) : null}

      <View style={styles.chrome} pointerEvents="box-none">
        <Pressable
          onPress={goBack}
          hitSlop={10}
          style={styles.chromeButton}
          accessibilityLabel="返回"
        >
          <Ionicons name="chevron-back" size={22} color={color.ink} />
        </Pressable>
        <View style={styles.chromeSpacer} pointerEvents="none" />
        <View style={styles.capsule}>
          <Pressable
            style={styles.capsuleButton}
            onPress={() => setMenuOpen((value) => !value)}
            accessibilityLabel="更多操作"
          >
            <Ionicons
              name="ellipsis-horizontal"
              size={18}
              color={color.ink}
            />
          </Pressable>
          <View style={styles.capsuleDivider} />
          <Pressable
            style={styles.capsuleButton}
            onPress={closeMiniApp}
            accessibilityLabel="关闭小程序"
          >
            <Ionicons name="close" size={18} color={color.ink} />
          </Pressable>
        </View>
      </View>

      <Modal
        transparent
        visible={menuOpen}
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={styles.menuBackdrop}
            onPress={() => setMenuOpen(false)}
          />
          <View style={[styles.menu, { top: insets.top + 48 }]}>
            <Text style={styles.menuTitle} numberOfLines={1}>
              {title}
            </Text>
            {onInfo ? (
              <Pressable
                style={styles.menuItem}
                onPress={() => {
                  setMenuOpen(false);
                  onInfo();
                }}
              >
                <Text style={styles.menuText}>应用信息</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setMenuOpen(false);
                setReloadKey((value) => value + 1);
              }}
            >
              <Text style={styles.menuText}>重新加载</Text>
            </Pressable>
            <View style={styles.menuDivider} />
            <Pressable style={styles.menuItem} onPress={closeMiniApp}>
              <Text style={[styles.menuText, styles.menuDanger]}>
                关闭小程序
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  chrome: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: CHROME_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    zIndex: 30,
    elevation: 20,
  },
  chromeButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(255,255,255,0.92)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(0,0,0,0.08)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: color.ink,
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  chromeSpacer: { flex: 1 },
  capsule: {
    flexDirection: "row",
    alignItems: "center",
    height: 30,
    borderRadius: 15,
    backgroundColor: "rgba(255,255,255,0.92)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(0,0,0,0.10)",
    overflow: "hidden",
    shadowColor: color.ink,
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  capsuleButton: {
    width: 36,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  capsuleDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
    backgroundColor: "rgba(0,0,0,0.14)",
  },
  modalRoot: { flex: 1 },
  menuBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.03)",
  },
  menu: {
    position: "absolute",
    right: 10,
    zIndex: 20,
    elevation: 12,
    minWidth: 150,
    backgroundColor: color.surface,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingVertical: 4,
    shadowColor: color.ink,
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
  },
  menuTitle: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
    fontSize: 12,
    color: color.muted,
  },
  menuItem: { paddingHorizontal: 14, paddingVertical: 11 },
  menuText: { fontSize: 14, color: color.ink },
  menuDanger: { color: color.danger },
  menuDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.lineSoft,
    marginVertical: 2,
  },
  webview: { flex: 1, backgroundColor: color.white },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  loadingName: {
    marginTop: 14,
    maxWidth: 260,
    fontSize: 16,
    fontWeight: "600",
    color: color.ink,
    textAlign: "center",
  },
  loadingSpinner: { marginTop: 18 },
  loadingHint: { marginTop: 8, fontSize: 12, color: color.muted },
  error: { color: color.danger, textAlign: "center", lineHeight: 21 },
  retry: {
    marginTop: 12,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  retryText: { color: color.white },
});
