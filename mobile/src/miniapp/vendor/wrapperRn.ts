import { WRAPPER_CSP } from "./appCsp";

/**
 * RN variant of the sandbox wrapper.
 *
 * Derived from `dashboard/src/components/MiniAppFrame/wrapper.ts`; the app
 * frame protocol (`octop-app` / `octop-app-host`) is unchanged. Only the
 * transport differs: the wrapper talks to React Native through
 * `window.ReactNativeWebView` instead of `window.parent`.
 *
 * Keep this file in sync with the dashboard wrapper and
 * `src/octop/infra/apps/sandbox.py:build_wrapper_doc`.
 */
export function buildWrapperDocRn(
  appHtml: string,
  csp: string = WRAPPER_CSP,
): string {
  const payload = JSON.stringify(appHtml).replace(/<\//g, "<\\/");
  return `<!doctype html>
<html>
<head>
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #fff; }
  iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; display: block; }
</style>
</head>
<body>
<script>
(function () {
  var APP_HTML = ${payload};
  var inner = document.createElement("iframe");
  var loads = 0;
  var dropped = false;

  function toBase64(value) {
    var bytes = value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    var chunk = 0x8000;
    var binary = "";
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function serialize(data) {
    return JSON.stringify(data, function (key, value) {
      if (value instanceof ArrayBuffer) return { __octop_bytes__: toBase64(value) };
      if (ArrayBuffer.isView(value)) return { __octop_bytes__: toBase64(value) };
      return value;
    });
  }
  function up(data) {
    try { window.ReactNativeWebView.postMessage(serialize(data)); } catch (e) {}
  }

  inner.setAttribute("sandbox", "allow-scripts");
  inner.setAttribute("title", "app");
  inner.addEventListener("load", function () {
    loads += 1;
    if (loads > 1) {
      dropped = true;
      try { inner.remove(); } catch (e) {}
      up({ source: "octop-app-host", type: "escaped" });
      return;
    }
    up({ source: "octop-app-host", type: "ready" });
  });

  function uploadTooLarge(data) {
    if (!data || data.type !== "request" || data.method !== "upload") return false;
    var bytes = data.params && data.params.bytes;
    var size = 0;
    if (bytes instanceof ArrayBuffer) size = bytes.byteLength;
    else if (bytes && typeof bytes.byteLength === "number") size = bytes.byteLength;
    return size > 3 * 1024 * 1024;
  }

  window.addEventListener("message", function (event) {
    if (!inner || dropped) return;
    if (event.source !== inner.contentWindow) return;
    // Do not let a multi-MB upload block the bridge; the page can compress
    // first. Reply with a normal bridge error so its promise rejects.
    if (uploadTooLarge(event.data)) {
      try {
        inner.contentWindow.postMessage({
          source: "octop-app-host",
          id: event.data.id,
          ok: false,
          error: "图片太大，请压缩后再上传"
        }, "*");
      } catch (e) {}
      return;
    }
    up(event.data);
  });

  window.__octopDeliver = function (data) {
    if (!inner || dropped) return;
    try {
      inner.contentWindow.postMessage(data, "*");
    } catch (e) {}
  };

  inner.srcdoc = APP_HTML;
  document.body.appendChild(inner);
})();
</script>
</body>
</html>`;
}
