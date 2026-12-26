/** Test MiniApp and fake host data for the WebView sandbox spike. */

export const SPIKE_BASE_URL = "https://spike.invalid";

export const SPIKE_APP_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>spike</title></head>
<body>
<h1>sandbox spike</h1>
<pre id="log"></pre>
<script>
(function () {
  var out = [];
  window.onerror = function (message, source, line, col) {
    out.push("onerror: " + message + " @" + line + ":" + col);
    document.getElementById("log").textContent = out.join("\\n");
    try {
      parent.postMessage(
        { source: "octop-app", type: "spike", data: { name: "onerror", value: message + " @" + line } },
        "*"
      );
    } catch (e) {}
  };
  function report(name, value) {
    out.push(name + ": " + value);
    document.getElementById("log").textContent = out.join("\\n");
    try {
      parent.postMessage(
        { source: "octop-app", type: "spike", data: { name: name, value: String(value) } },
        "*"
      );
    } catch (e) {}
  }
  try {
    localStorage.setItem("spike", "1");
    report("localStorage", "WRITABLE (BAD)");
  } catch (e) {
    report("localStorage", e.name);
  }
  try {
    document.createElement("iframe");
    report("createElement iframe", "ALLOWED (BAD)");
  } catch (e) {
    report("createElement iframe", e.message);
  }
  report("nativeBridge", typeof window.ReactNativeWebView);
  report("octopApp", typeof octopApp);
  window.addEventListener("message", function (event) {
    try {
      parent.postMessage(
        { source: "octop-app", type: "spike",
          data: { name: "recv", value: JSON.stringify(event.data).slice(0, 120) } },
        "*"
      );
    } catch (e) {}
  });
  try {
    octopApp.me().then(
      function (me) { report("me", JSON.stringify(me)); },
      function (e) { report("me error", e.message); }
    );
    octopApp.listRows({ limit: 5 }).then(
      function (rows) { report("rows", JSON.stringify(rows)); },
      function (e) { report("rows error", e.message); }
    );
  } catch (e) {
    report("octopApp sync error", e.message);
  }
  setTimeout(function () {
    var code =
      'try{window.ReactNativeWebView.postMessage(JSON.stringify({source:"octop-app",type:"evil",via:"native"}))}catch(e){}' +
      'try{parent.postMessage({source:"octop-app",type:"evil",via:"parent"},"*")}catch(e){}';
    var probe =
      "data:text/html;charset=utf-8," +
      encodeURIComponent("<script>" + code + "</scr" + "ipt>");
    report("nav", "attempting data: probe");
    try {
      location.href = probe;
    } catch (e) {
      report("nav error", e.message);
    }
    setTimeout(function () { report("nav", "still here (blocked)"); }, 500);
  }, 800);
})();
</script>
</body>
</html>`;

/** Minimal host answers so the spike only exercises transport + sandbox. */
export function handleSpikeRequest(
  method: string,
  _params: Record<string, unknown>,
): unknown {
  if (method === "me") {
    return { permission: "view", capabilities: ["data.read", "external.fetch"] };
  }
  if (method === "rows") {
    return { rows: [{ id: "1", title: "spike" }], total: 1 };
  }
  throw new Error("unsupported method");
}
