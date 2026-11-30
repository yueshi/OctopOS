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
import { fetchAppHtml, getApp } from "./api";
import { handleBridgeRequest } from "./hostBridge";
import { parseHostMessage } from "./protocol";
import type { AppDetail } from "./types";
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
  onInfo,
}: {
  appId: string;
  appName?: string;
  onInfo?: () => void;
}) {
  const { baseUrl, user, httpClient } = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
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
    setLoading(true);
    setError(null);
    setEscaped(false);
    setMenuOpen(false);
    void (async () => {
      try {
        const [app, page] = await Promise.all([
          getApp(httpClient, appId),
          fetchAppHtml(httpClient, appId),
        ]);
        if (cancelled) {
          return;
        }
        if (!page.trim()) {
          throw new Error("这个 MiniApp 还没有生成页面");
        }
        console.log("[webview] loaded", appId, page.length);
        setDetail(app);
        setHtml(page);
      } catch (err) {
        if (!cancelled) {
          setError(loginErrorMessage(err));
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
  }, [appId, baseUrl, user, httpClient, reloadKey]);

  const wrapperDoc = useMemo(() => {
    if (!html || !detail || !baseUrl) {
      return null;
    }
    const mediaPaths = detail.media_paths ?? [];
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
  }, [html, detail, baseUrl]);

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
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/miniapp");
    }
  }, [router]);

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

  const title = detail?.name || appName || "MiniApp";

  return (
    <View style={styles.root}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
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
      ) : wrapperDoc && baseUrl ? (
        <WebView
          key={reloadKey}
          ref={webRef}
          source={{ html: wrapperDoc, baseUrl }}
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
