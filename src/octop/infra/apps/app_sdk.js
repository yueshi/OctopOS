(function () {
  var pending = new Map();
  var seq = 0;
  var PUBLIC = window.__OCTOP_PUBLIC__ === true;
  var PUBLIC_METHODS = {
    schema: 1,
    tables: 1,
    rows: 1,
    asset: 1,
    service: 1,
    artifacts: 1,
    artifactMeta: 1,
    artifact: 1,
    scene: 1
  };
  var TIMEOUT_MS = 30000;
  var dataListeners = [];
  var eventListeners = [];
  var viewportListeners = [];
  var visibilityListeners = [];
  var themeListeners = [];
  var tierListeners = [];
  var RENDER_TIERS = { html2d: 1, css3d: 1, "svg2.5d": 1, webgl2: 1, webgpu: 1 };
  function notify(listeners, payload) {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](payload); } catch (e) {}
    }
  }
  function readSafeArea() {
    try {
      var probe = document.createElement("div");
      probe.style.cssText =
        "position:fixed;left:0;top:0;width:0;height:0;" +
        "padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);" +
        "padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);";
      document.documentElement.appendChild(probe);
      var style = window.getComputedStyle(probe);
      var value = {
        top: parseFloat(style.paddingTop) || 0,
        right: parseFloat(style.paddingRight) || 0,
        bottom: parseFloat(style.paddingBottom) || 0,
        left: parseFloat(style.paddingLeft) || 0
      };
      probe.remove();
      return value;
    } catch (e) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
  }
  function detectGpu() {
    var gpu = { webgl2: false, webgpu: !!navigator.gpu, maxTextureSize: 0 };
    try {
      var canvas = document.createElement("canvas");
      var context = canvas.getContext("webgl2");
      if (context) {
        gpu.webgl2 = true;
        gpu.maxTextureSize = Number(context.getParameter(context.MAX_TEXTURE_SIZE)) || 0;
        var lose = context.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      }
    } catch (e) {}
    return gpu;
  }
  function detectDevice() {
    var width = window.innerWidth || 0;
    var height = window.innerHeight || 0;
    var coarse = false;
    try { coarse = window.matchMedia("(pointer: coarse)").matches; } catch (e) {}
    var platform = coarse ? (Math.min(width, height) >= 768 ? "tablet" : "mobile") : "pc";
    var input = [];
    if (window.PointerEvent) input.push("pointer");
    if ((navigator.maxTouchPoints || 0) > 0) input.push("touch");
    if (!coarse) input.push("keyboard");
    if (navigator.getGamepads) input.push("gamepad");
    return {
      platform: platform,
      layout: width < 600 ? "compact" : (width < 1024 ? "regular" : "expanded"),
      input: input,
      dpr: window.devicePixelRatio || 1,
      viewport: { width: width, height: height },
      safeArea: readSafeArea(),
      gpu: detectGpu(),
      renderTier: "html2d",
      quality: "medium"
    };
  }
  function normalizeProfile(raw) {
    var source = raw && typeof raw === "object" ? raw : {};
    var tiers = [];
    if (Array.isArray(source.tiers)) {
      for (var i = 0; i < source.tiers.length; i++) {
        var item = source.tiers[i];
        if (RENDER_TIERS[item] && tiers.indexOf(item) < 0) tiers.push(item);
      }
    }
    var fallback = source.fallback === "svg2.5d" || source.fallback === "html2d"
      ? source.fallback
      : "html2d";
    var defaultTier = RENDER_TIERS[source.default] && tiers.indexOf(source.default) >= 0
      ? source.default
      : (tiers.length ? tiers[0] : "html2d");
    if (!tiers.length) tiers = [defaultTier];
    if (tiers.indexOf(fallback) < 0) fallback = tiers.indexOf("html2d") >= 0 ? "html2d" : tiers[0];
    return {
      default: defaultTier,
      tiers: tiers,
      fallback: fallback,
      engine: source.engine || null,
      quality: source.quality && typeof source.quality === "object" ? source.quality : {},
      scene: typeof source.scene === "string" ? source.scene : "",
      assets: Array.isArray(source.assets) ? source.assets : []
    };
  }
  function tierSupported(candidate, tier) {
    if (tier === "webgl2") return !!(candidate.gpu && candidate.gpu.webgl2);
    if (tier === "webgpu") return !!(candidate.gpu && candidate.gpu.webgpu);
    return true;
  }
  function chooseTier(profile, candidate) {
    var desired = profile.default || "html2d";
    if (desired === "webgpu") {
      desired = candidate.gpu && candidate.gpu.webgpu
        ? "webgpu"
        : candidate.gpu && candidate.gpu.webgl2
          ? "webgl2"
          : profile.fallback;
    }
    if (desired === "webgl2" && !(candidate.gpu && candidate.gpu.webgl2)) {
      desired = profile.fallback;
    }
    if (profile.tiers.indexOf(desired) < 0 || !tierSupported(candidate, desired)) {
      desired = profile.fallback;
    }
    if (profile.tiers.indexOf(desired) < 0 || !tierSupported(candidate, desired)) {
      desired = "html2d";
    }
    return desired;
  }
  function layoutFor(width) {
    return width < 600 ? "compact" : (width < 1024 ? "regular" : "expanded");
  }
  function updateViewport() {
    device.viewport = {
      width: (typeof window !== "undefined" && window.innerWidth) || 0,
      height: (typeof window !== "undefined" && window.innerHeight) || 0
    };
    device.layout = layoutFor(device.viewport.width);
    notify(viewportListeners, { viewport: device.viewport, layout: device.layout });
  }
  var device = window.__OCTOP_DEVICE__ && typeof window.__OCTOP_DEVICE__ === "object"
    ? window.__OCTOP_DEVICE__
    : detectDevice();
  var renderProfile = normalizeProfile(window.__OCTOP_RENDER__);
  if (!device.renderTier || device.renderTier === "html2d") {
    device.renderTier = chooseTier(renderProfile, device);
  }
  if (!device.quality) {
    device.quality = (renderProfile.quality && renderProfile.quality[device.platform]) ||
      (renderProfile.quality && renderProfile.quality.desktop) || "medium";
  }
  if (typeof window !== "undefined") {
    window.addEventListener("resize", updateViewport);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", function () {
      notify(visibilityListeners, {
        hidden: document.hidden,
        state: document.visibilityState
      });
    });
  }
  try {
    var darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
    var onThemeChange = function () {
      notify(themeListeners, { theme: darkQuery.matches ? "dark" : "light" });
    };
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", onThemeChange);
    else if (darkQuery.addListener) darkQuery.addListener(onThemeChange);
  } catch (e) {}
  function setTier(next, reason) {
    if (!RENDER_TIERS[next] || renderProfile.tiers.indexOf(next) < 0 ||
        !tierSupported(device, next)) {
      return device.renderTier;
    }
    var previous = device.renderTier;
    device.renderTier = next;
    notify(tierListeners, { tier: next, previous: previous, reason: reason || "host" });
    return next;
  }
  // Captured before any app script runs; the freeze installs first.
  var find = Document.prototype.querySelector;
  function intact() {
    try {
      if (typeof window.RTCPeerConnection !== "undefined") return false;
      if (typeof window.webkitRTCPeerConnection !== "undefined") return false;
      if (typeof window.mozRTCPeerConnection !== "undefined") return false;
      return !find.call(document, "iframe,frame,object,embed,portal");
    } catch (e) {
      return false;
    }
  }
  function reportIntegrity() {
    try {
      parent.postMessage(
        {
          source: "octop-app",
          type: "violation",
          kind: "sandbox_integrity",
          directive: "sandbox-integrity",
          blockedURI: "",
          disposition: "enforce"
        },
        "*"
      );
    } catch (e) {}
  }
  function call(method, params, timeoutMs) {
    if (PUBLIC && !PUBLIC_METHODS[method]) {
      return Promise.reject(new Error("This is a read-only public link"));
    }
    if (!intact()) {
      reportIntegrity();
      return Promise.reject(new Error("Sandbox integrity check failed"));
    }
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var entry = { resolve: resolve, reject: reject, timer: null };
      pending.set(id, entry);
      // The host may go away mid-request (the frame was remounted); reject
      // instead of leaving the caller's promise pending forever.
      entry.timer = setTimeout(function () {
        pending.delete(id);
        reject(new Error("Request timed out"));
      }, timeoutMs || TIMEOUT_MS);
      parent.postMessage(
        { source: "octop-app", type: "request", id: id, method: method, params: params || {} },
        "*"
      );
    });
  }
  function emitDataChange(detail) {
    for (var i = 0; i < dataListeners.length; i++) {
      try { dataListeners[i](detail); } catch (e) {}
    }
    try {
      window.dispatchEvent(new CustomEvent("octop:data-changed", { detail: detail }));
    } catch (e) {}
  }
  function emitAppEvent(detail) {
    for (var i = 0; i < eventListeners.length; i++) {
      try { eventListeners[i](detail); } catch (e) {}
    }
    try {
      window.dispatchEvent(new CustomEvent("octop:app-event", { detail: detail }));
    } catch (e) {}
  }
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.source !== "octop-app-host") return;
    if (data.type === "data-changed") {
      emitDataChange(data.data || {});
      return;
    }
    if (data.type === "app-event") {
      emitAppEvent(data.data || {});
      return;
    }
    var entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (entry.timer) clearTimeout(entry.timer);
    if (data.ok) entry.resolve(data.data);
    else entry.reject(new Error(data.error || "Request failed"));
  });
  // Report what the browser blocked. A page that tries to reach a remote
  // origin after the fact is worth seeing in the audit log even though the
  // CSP already stopped it.
  window.addEventListener("securitypolicyviolation", function (event) {
    parent.postMessage(
      {
        source: "octop-app",
        type: "violation",
        directive: event.violatedDirective || "",
        blockedURI: event.blockedURI || "",
        disposition: event.disposition || ""
      },
      "*"
    );
  });
  window.octopApp = {
    device: device,
    viewport: {
      onResize: function (callback) {
        if (typeof callback !== "function") return function () {};
        viewportListeners.push(callback);
        callback({ viewport: device.viewport, layout: device.layout });
        return function () {
          var index = viewportListeners.indexOf(callback);
          if (index >= 0) viewportListeners.splice(index, 1);
        };
      },
      onVisibility: function (callback) {
        if (typeof callback !== "function") return function () {};
        visibilityListeners.push(callback);
        return function () {
          var index = visibilityListeners.indexOf(callback);
          if (index >= 0) visibilityListeners.splice(index, 1);
        };
      },
      onTheme: function (callback) {
        if (typeof callback !== "function") return function () {};
        themeListeners.push(callback);
        return function () {
          var index = themeListeners.indexOf(callback);
          if (index >= 0) themeListeners.splice(index, 1);
        };
      },
      onLocale: function (callback) {
        if (typeof callback === "function") {
          callback({
            locale: window.__OCTOP_LOCALE__ ||
              (document.documentElement && document.documentElement.lang) || "en"
          });
        }
        return function () {};
      }
    },
    input: {
      types: device.input,
      on: function (type, callback) {
        if (typeof callback !== "function" || typeof window === "undefined") {
          return function () {};
        }
        var name = String(type || "");
        var options = name.indexOf("pointer") === 0 || name.indexOf("touch") === 0
          ? { passive: true }
          : false;
        window.addEventListener(name, callback, options);
        return function () { window.removeEventListener(name, callback, options); };
      }
    },
    render: {
      tier: function () { return device.renderTier; },
      requestTier: function (tier) { return setTier(tier, "app"); },
      onTierChange: function (callback) {
        if (typeof callback !== "function") return function () {};
        tierListeners.push(callback);
        return function () {
          var index = tierListeners.indexOf(callback);
          if (index >= 0) tierListeners.splice(index, 1);
        };
      }
    },
    me: function () {
      if (PUBLIC) {
        return Promise.resolve({
          permission: "view",
          authenticated: false,
          viewer: null,
          is_owner: false
        });
      }
      return call("me");
    },
    schema: function (table) { return call("schema", { table: table || null }); },
    tables: function () { return call("tables"); },
    listRows: function (options) {
      var opts = options || {};
      return call("rows", {
        limit: opts.limit,
        offset: opts.offset,
        table: opts.table || null,
        filters: opts.filters,
        sort: opts.sort,
        expandRefs: opts.expandRefs === true
      });
    },
    aggregate: function (options) { return call("aggregate", options || {}); },
    appendRow: function (row, options) {
      return call("append", { row: row, table: (options || {}).table || null });
    },
    updateRow: function (rowId, values, options) {
      var opts = options || {};
      return call("update", {
        rowId: rowId || "",
        row: values || {},
        table: opts.table || null,
        expectedVersion: opts.expectedVersion
      });
    },
    updateRows: function (rows, options) {
      var opts = options || {};
      return call("updateMany", {
        rows: rows || [],
        table: opts.table || null
      });
    },
    deleteRow: function (rowId, options) {
      var opts = options || {};
      return call("remove", {
        rowId: rowId || "",
        table: opts.table || null,
        expectedVersion: opts.expectedVersion
      });
    },
    generate: function (prompt, options) {
      return call("generate", {
        prompt: prompt || "",
        system: (options || {}).system || ""
      });
    },
    upload: function (file) {
      if (!file || typeof file.arrayBuffer !== "function") {
        return Promise.reject(new Error("upload requires a File"));
      }
      return file.arrayBuffer().then(function (buffer) {
        return call("upload", {
          fileName: file.name || "upload.png",
          fileType: file.type || "",
          bytes: buffer
        }, 120000);
      });
    },
    runTask: function (options) {
      var opts = options || {};
      return call("runTask", {
        taskType: opts.taskType || "",
        table: opts.table || null,
        rowId: opts.rowId || "",
        input: opts.input || {},
        idempotencyKey: opts.idempotencyKey || ""
      });
    },
    getTask: function (taskId) {
      return call("getTask", { taskId: taskId || "" });
    },
    cancelTask: function (taskId) {
      return call("cancelTask", { taskId: taskId || "" });
    },
    launchGame: function (gameId) {
      return call("launchGame", { gameId: gameId || "" });
    },
    composeMessage: function (text) {
      return call("composeMessage", { text: text || "" });
    },
    onDataChange: function (callback) {
      if (typeof callback !== "function") return function () {};
      dataListeners.push(callback);
      return function () {
        var index = dataListeners.indexOf(callback);
        if (index >= 0) dataListeners.splice(index, 1);
      };
    },
    onEvent: function (callback) {
      if (typeof callback !== "function") return function () {};
      eventListeners.push(callback);
      return function () {
        var index = eventListeners.indexOf(callback);
        if (index >= 0) eventListeners.splice(index, 1);
      };
    },
    openExternal: function (url) { return call("openExternal", { url: url || "" }); },
    asset: function (name) { return call("asset", { name: name || "" }); },
    artifacts: {
      list: function (options) { return call("artifacts", options || {}); },
      get: function (artifactId) {
        return call("artifactMeta", { artifactId: artifactId || "" });
      },
      load: function (artifactId) {
        return call("artifact", { artifactId: artifactId || "" }, 120000);
      }
    },
    assets: {
      load: function (artifactId) {
        return call("artifact", { artifactId: artifactId || "" }, 120000);
      },
      list: function (options) { return call("artifacts", options || {}); }
    },
    scene: {
      load: function () { return call("scene"); }
    },
    engine: {
      THREE: window.THREE || null,
      mount: function (canvas, scene, options) {
        if (!window.__OCTOP_ENGINE__) {
          return Promise.reject(new Error("3D engine is unavailable"));
        }
        return window.__OCTOP_ENGINE__.mount(canvas, scene, options || {});
      },
      dispose: function (canvas) {
        if (window.__OCTOP_ENGINE__) window.__OCTOP_ENGINE__.dispose(canvas);
      }
    },
    events: function (options) { return call("events", options || {}); },
    ackEvents: function (eventIds) {
      return call("ackEvents", { event_ids: eventIds || [] });
    },
    emitEvent: function (eventType, payload, options) {
      var opts = options || {};
      return call("emitEvent", {
        event_type: eventType || "",
        payload: payload || {},
        summary: opts.summary || "",
        client_event_id: opts.clientEventId || ""
      });
    },
    service: function (name) {
      return {
        call: function (tool, args) {
          return call("service", { name: name || "", tool: tool || "", args: args || {} });
        },
        callDetailed: function (tool, args) {
          return call("serviceDetailed", {
            name: name || "",
            tool: tool || "",
            args: args || {}
          });
        },
        image: function (url) {
          return call("serviceImage", { name: name || "", url: url || "" });
        },
        invoke: function (tool, args, options) {
          var opts = options || {};
          var key = opts.idempotencyKey || (
            "k_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
          );
          return call("serviceInvoke", {
            name: name || "",
            tool: tool || "",
            args: args || {},
            idempotencyKey: key,
            confirmationToken: opts.confirmationToken || ""
          });
        },
        operation: function (opId) {
          return call("serviceOperation", { name: name || "", opId: opId || "" });
        },
        resolveOperation: function (opId, status, options) {
          var opts = options || {};
          return call("serviceResolveOperation", {
            name: name || "",
            opId: opId || "",
            status: status || "failed",
            result: opts.result === undefined ? null : opts.result,
            errorMessage: opts.errorMessage || ""
          });
        },
        upload: function (file, options) {
          if (!file || typeof file.slice !== "function") {
            return Promise.reject(new Error("upload requires a File"));
          }
          var opts = options || {};
          return call("serviceUploadStart", {
            name: name || "",
            fileName: file.name || "upload",
            fileType: file.type || "",
            size: file.size,
            purpose: opts.purpose || ""
          }).then(function (start) {
            var uploadId = String((start && start.upload_id) || "");
            var chunkBytes = Number((start && start.max_chunk_bytes) || 4194304);
            var index = 0;
            function send(offset) {
              if (offset >= file.size) {
                return call("serviceUploadFinish", {
                  name: name || "",
                  uploadId: uploadId
                }, 300000);
              }
              var end = Math.min(offset + chunkBytes, file.size);
              return file.slice(offset, end).arrayBuffer().then(function (buffer) {
                return call("serviceUploadChunk", {
                  name: name || "",
                  uploadId: uploadId,
                  index: index,
                  bytes: buffer
                }, 120000).then(function () {
                  index += 1;
                  return send(end);
                });
              });
            }
            return send(0);
          });
        },
        mediaUrl: function (assetId) {
          return call("serviceMediaToken", {
            name: name || "",
            assetId: assetId || ""
          }).then(function (result) {
            return result && result.url ? result.url : "";
          });
        }
      };
    }
  };
})();
