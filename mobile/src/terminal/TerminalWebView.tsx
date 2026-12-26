import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { type WebViewMessageEvent } from "react-native-webview";

import { TerminalApi, type TerminalContext } from "../core/api/terminal";
import { loginErrorMessage, useAuth } from "../features/auth";
import { color, radius } from "../theme";
import { WebView, type WebViewHandle } from "../miniapp/webview";
import { TERMINAL_HTML } from "./html";
import {
  isFatalCloseCode,
  newSessionId,
  parsePageFrame,
  reconnectDelayMs,
  terminalWsUrl,
} from "./protocol";

type Status = "checking" | "connecting" | "connected" | "closed" | "error";

const MAX_ATTEMPTS = 8;

function closeDetail(code: number, reason?: string): string {
  if (code === 4001) return "登录已过期，请重新登录";
  if (code === 4003) return "仅管理员可以访问终端";
  if (code === 4029) return "服务器终端会话已达上限，请稍后再试";
  if (code === 4033) return "该终端会话属于其他用户";
  if (code === 4404) return "找不到该专家";
  if (code === 1011) return "终端会话启动失败";
  return reason || `连接已关闭（${code}）`;
}

/** App-owned xterm page; kept outside the MiniApp sandbox (needs WebSocket). */
export function TerminalWebView({ agentId }: { agentId: string }) {
  const { user, baseUrl, token, httpClient } = useAuth();
  const webRef = useRef<WebViewHandle>(null);
  const sessionId = useRef(newSessionId()).current;
  const pageReady = useRef(false);
  const allowed = useRef(false);
  const attempt = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const [status, setStatus] = useState<Status>("checking");
  const [detail, setDetail] = useState<string | null>(null);
  const [, setContext] = useState<TerminalContext | null>(null);

  const connect = useCallback(() => {
    if (!alive.current || !allowed.current || !pageReady.current) return;
    if (!baseUrl || !token) {
      setStatus("error");
      setDetail("登录状态不可用，请重新登录");
      return;
    }
    setStatus("connecting");
    const url = terminalWsUrl(baseUrl, agentId, token, sessionId);
    webRef.current?.injectJavaScript(
      `window.__octopTerminal && window.__octopTerminal.connect(${JSON.stringify(url)}); true;`,
    );
  }, [agentId, baseUrl, sessionId, token]);

  const connectRef = useRef(connect);
  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  // Admin gate + capability probe. The server repeats the admin check on both
  // the context endpoint and the WebSocket upgrade.
  useEffect(() => {
    alive.current = true;
    if (!user) return;
    if (user.role !== "admin") {
      setStatus("error");
      setDetail("仅管理员可以访问终端");
      return;
    }
    let cancelled = false;
    setStatus("checking");
    setDetail(null);
    new TerminalApi(httpClient)
      .context(agentId)
      .then((ctx) => {
        if (cancelled) return;
        setContext(ctx);
        if (!ctx.terminal_supported) {
          setStatus("error");
          setDetail(ctx.terminal_unsupported_reason || "当前服务器不支持终端");
          return;
        }
        allowed.current = true;
        setStatus("connecting");
        connectRef.current();
      })
      .catch((error) => {
        if (cancelled) return;
        setStatus("error");
        setDetail(loginErrorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, httpClient, user]);

  useEffect(() => {
    return () => {
      alive.current = false;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      webRef.current?.injectJavaScript(
        "window.__octopTerminal && window.__octopTerminal.dispose(); true;",
      );
    };
  }, []);

  const scheduleReconnect = useCallback((code: number, reason?: string) => {
    if (!alive.current) return;
    if (isFatalCloseCode(code)) {
      setStatus("error");
      setDetail(closeDetail(code, reason));
      return;
    }
    if (attempt.current >= MAX_ATTEMPTS) {
      setStatus("error");
      setDetail("与服务器的连接已断开，请返回后重试");
      return;
    }
    attempt.current += 1;
    const delay = reconnectDelayMs(attempt.current);
    setStatus("closed");
    setDetail(`连接断开，${Math.ceil(delay / 1000)} 秒后重连…`);
    retryTimer.current = setTimeout(() => connectRef.current(), delay);
  }, []);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const frame = parsePageFrame(event.nativeEvent.data);
      if (!frame) return;
      if (frame.type === "ready") {
        pageReady.current = true;
        connectRef.current();
        return;
      }
      if (frame.type === "connected") {
        attempt.current = 0;
        setStatus("connected");
        setDetail(null);
        return;
      }
      if (frame.type === "closed") {
        scheduleReconnect(frame.code ?? 0, frame.reason);
        return;
      }
      if (frame.type === "exit") {
        setStatus("closed");
        setDetail(`进程已退出（code ${frame.code ?? 0}）`);
        return;
      }
      if (frame.type === "server-error") {
        setStatus("error");
        setDetail(frame.message ?? "终端错误");
      }
    },
    [scheduleReconnect],
  );

  const retry = useCallback(() => {
    if (!allowed.current) return;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    attempt.current = 0;
    setDetail(null);
    connectRef.current();
  }, []);

  const onShouldStartLoadWithRequest = useCallback(
    (request: { url: string }) =>
      request.url === "about:blank" ||
      request.url.startsWith("data:") ||
      request.url.startsWith("file:"),
    [],
  );

  return (
    <View style={styles.container}>
      {status !== "connected" ? (
        <View style={styles.banner}>
          {status === "error" ? (
            <>
              <Text style={styles.bannerText} numberOfLines={2}>
                {detail ?? "终端不可用"}
              </Text>
              {allowed.current ? (
                <Pressable style={styles.retry} onPress={retry}>
                  <Text style={styles.retryText}>重试</Text>
                </Pressable>
              ) : null}
            </>
          ) : (
            <>
              <ActivityIndicator size="small" color={color.tealBright} />
              <Text style={styles.bannerText} numberOfLines={2}>
                {detail ??
                  (status === "checking" ? "正在检查终端…" : "正在连接终端…")}
              </Text>
            </>
          )}
        </View>
      ) : null}
      <WebView
        ref={webRef}
        source={{ html: TERMINAL_HTML }}
        originWhitelist={["*"]}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        javaScriptEnabled
        domStorageEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        cacheEnabled={false}
        setSupportMultipleWindows={false}
        mixedContentMode="never"
        scrollEnabled={false}
        bounces={false}
        textZoom={100}
        style={styles.web}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0f1513" },
  web: { flex: 1, backgroundColor: "#0f1513" },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    backgroundColor: "#111a17",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#22302c",
  },
  bannerText: {
    flex: 1,
    color: "#cfe6e0",
    fontSize: 12,
    lineHeight: 16,
  },
  retry: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.chip,
    backgroundColor: "#1c2a26",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#2c423b",
  },
  retryText: { color: color.tealBright, fontSize: 12, fontWeight: "600" },
});
