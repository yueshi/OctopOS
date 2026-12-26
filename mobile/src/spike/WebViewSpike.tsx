import {
  useMemo,
  useRef,
  useState,
  type ForwardRefExoticComponent,
  type RefAttributes,
} from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  WebView as RNWebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from "react-native-webview";

import { buildAppCsp, buildWrapperCsp } from "../miniapp/vendor/appCsp";
import { buildSrcDoc } from "../miniapp/vendor/sdk";
import { buildWrapperDocRn } from "../miniapp/vendor/wrapperRn";
import {
  handleSpikeRequest,
  SPIKE_APP_HTML,
  SPIKE_BASE_URL,
} from "./fixtures";

type WebViewHandle = { injectJavaScript: (script: string) => void };

// react-native-webview 14.0.1 root types declare a generic class whose default
// props parameter collapses to `never` under React 19 types. The runtime export
// is a function component, so cast to the shape we actually use.
const WebView = RNWebView as unknown as ForwardRefExoticComponent<
  WebViewProps & RefAttributes<WebViewHandle>
>;

type SpikeMessage = {
  source?: string;
  type?: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  data?: unknown;
  ok?: boolean;
  error?: string;
  via?: string;
  directive?: string;
  blockedURI?: string;
};

export function WebViewSpike() {
  const webRef = useRef<WebViewHandle>(null);
  const [log, setLog] = useState<string[]>([]);

  const wrapperDoc = useMemo(() => {
    const appDoc = buildSrcDoc(SPIKE_APP_HTML, {
      csp: buildAppCsp([], SPIKE_BASE_URL),
    });
    return buildWrapperDocRn(
      appDoc,
      buildWrapperCsp([], SPIKE_BASE_URL),
    );
  }, []);

  function append(line: string) {
    console.log(`[spike] ${line}`);
    setLog((prev) => [...prev.slice(-99), line]);
  }

  function reply(payload: Record<string, unknown>) {
    webRef.current?.injectJavaScript(
      `window.__octopDeliver(${JSON.stringify(payload)}); true;`,
    );
  }

  function onMessage(event: WebViewMessageEvent) {
    let data: SpikeMessage;
    try {
      data = JSON.parse(event.nativeEvent.data) as SpikeMessage;
    } catch {
      append("malformed JSON from WebView");
      return;
    }

    if (data.source === "octop-app-host" && data.type === "ready") {
      append("wrapper ready");
      return;
    }
    if (data.source === "octop-app-host" && data.type === "escaped") {
      append("ESCAPED: wrapper dropped the app frame");
      return;
    }
    if (data.source === "octop-app" && data.type === "spike") {
      append(`app: ${JSON.stringify(data.data)}`);
      return;
    }
    if (data.source === "octop-app" && data.type === "evil") {
      append(`EVIL PAGE LOADED via ${data.via ?? "?"}`);
      return;
    }
    if (data.source === "octop-app" && data.type === "violation") {
      append(`violation: ${data.directive ?? ""} ${data.blockedURI ?? ""}`);
      return;
    }
    if (
      data.source !== "octop-app" ||
      data.type !== "request" ||
      typeof data.id !== "number" ||
      typeof data.method !== "string"
    ) {
      append(`IGNORED: ${JSON.stringify(data)}`);
      return;
    }
    try {
      const result = handleSpikeRequest(data.method, data.params ?? {});
      reply({ source: "octop-app-host", id: data.id, ok: true, data: result });
    } catch (err) {
      reply({
        source: "octop-app-host",
        id: data.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function onShouldStartLoadWithRequest(request: { url: string }) {
    const allowed =
      request.url === "about:blank" || request.url.startsWith(SPIKE_BASE_URL);
    append(`${allowed ? "allow" : "BLOCK"} navigation: ${request.url}`);
    return allowed;
  }

  return (
    <View style={styles.root}>
      <WebView
        ref={webRef}
        source={{ html: wrapperDoc, baseUrl: SPIKE_BASE_URL }}
        originWhitelist={["about:blank", SPIKE_BASE_URL]}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        onLoadEnd={() => append("wrapper load end")}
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
      <ScrollView style={styles.log}>
        {log.map((line, index) => (
          <Text key={index} style={styles.logLine}>
            {line}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#fff" },
  webview: { flex: 1 },
  log: { maxHeight: 180, borderTopWidth: 1, borderTopColor: "#ddd" },
  logLine: { fontSize: 11, fontFamily: "monospace", paddingHorizontal: 8 },
});
