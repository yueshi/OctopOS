import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildAppCsp, buildWrapperCsp } from "../src/miniapp/vendor/appCsp";
import { buildSrcDoc } from "../src/miniapp/vendor/sdk";
import { buildWrapperDocRn } from "../src/miniapp/vendor/wrapperRn";
import { SPIKE_APP_HTML, SPIKE_BASE_URL } from "../src/spike/fixtures";

const HOST_SCRIPT = `
(function () {
  window.__spikeLog = [];
  function log(item) { window.__spikeLog.push(item); }
  function reply(message) {
    log({ reply: typeof window.__octopDeliver, id: message.id });
    Promise.resolve().then(function () {
      if (window.__octopDeliver) window.__octopDeliver(message);
    });
  }
  function handle(data) {
    if (!data || typeof data !== "object") return;
    if (data.source === "octop-app-host") { log({ host: data.type, error: data.error }); return; }
    if (data.source !== "octop-app") return;
    if (data.type === "spike") { log(data.data); return; }
    if (data.type === "evil") { log({ evil: true, via: data.via }); return; }
    if (data.type === "violation") {
      log({ violation: data.directive, blockedURI: data.blockedURI });
      return;
    }
    if (data.type !== "request" || typeof data.id !== "number") return;
    log({ request: data.method, id: data.id });
    if (data.method === "me") {
      reply({ source: "octop-app-host", id: data.id, ok: true,
        data: { permission: "view", capabilities: ["data.read", "external.fetch"] } });
      return;
    }
    if (data.method === "rows") {
      reply({ source: "octop-app-host", id: data.id, ok: true,
        data: { rows: [{ id: "1", title: "spike" }], total: 1 } });
      return;
    }
    reply({ source: "octop-app-host", id: data.id, ok: false, error: "unsupported method" });
  }
  window.ReactNativeWebView = {
    postMessage: function (text) {
      var data;
      try { data = JSON.parse(text); } catch (e) { log({ parseError: String(e) }); return; }
      log({ up: (data.source || "?") + ":" + (data.type || "?") + (data.method ? ":" + data.method : "") });
      handle(data);
    }
  };
  setTimeout(function () {
    var pre = document.createElement("pre");
    pre.id = "spike-result";
    pre.textContent = JSON.stringify(window.__spikeLog, null, 2);
    document.body.appendChild(pre);
  }, 3000);
})();
`;

const appDoc = buildSrcDoc(SPIKE_APP_HTML, {
  csp: buildAppCsp([], SPIKE_BASE_URL),
});
const wrapperDoc = buildWrapperDocRn(
  appDoc,
  buildWrapperCsp([], SPIKE_BASE_URL),
);
const html = wrapperDoc.replace(
  "<body>",
  `<body>\n<script>${HOST_SCRIPT}</script>`,
);
const out = resolve("mobile/spike/harness.html");
writeFileSync(out, html);
console.log(`wrote ${out} (${html.length} bytes)`);
