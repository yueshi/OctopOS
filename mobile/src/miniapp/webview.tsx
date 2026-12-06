import type { ForwardRefExoticComponent, RefAttributes } from "react";
import {
  WebView as RNWebView,
  type WebViewProps,
} from "react-native-webview";

/** Methods the host actually calls on the WebView instance. */
export type WebViewHandle = {
  injectJavaScript: (script: string) => void;
  goBack: () => void;
};

// react-native-webview 14.0.1's root types declare a generic class whose
// default props parameter collapses to `never` under React 19 types. The
// runtime export is a function component; cast to the shape we use.
export const WebView = RNWebView as unknown as ForwardRefExoticComponent<
  WebViewProps & RefAttributes<WebViewHandle>
>;
