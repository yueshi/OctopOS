import { beforeAll, describe, expect, it, vi } from "vitest";

import { APP_SDK, WEBRTC_FREEZE, buildSrcDoc, hasEmbeddedFrame } from "./sdk";

beforeAll(() => {
  // jsdom has no canvas implementation; the host probe must not log an
  // "Not implemented" error for every buildSrcDoc call.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

describe("APP_SDK", () => {
  it("parses as JavaScript", () => {
    expect(() => new Function(APP_SDK)).not.toThrow();
  });

  it("reports CSP violations to the host", () => {
    expect(APP_SDK).toContain("securitypolicyviolation");
    expect(APP_SDK).toContain('type: "violation"');
    expect(APP_SDK).toContain("blockedURI");
  });

  it("refuses bridge calls when the freeze invariants fail", () => {
    expect(APP_SDK).toContain("sandbox-integrity");
    expect(APP_SDK).toContain("RTCPeerConnection");
    expect(APP_SDK).toContain("iframe,frame,object,embed,portal");
  });

  it("exposes server-side aggregation", () => {
    expect(APP_SDK).toContain("aggregate: function");
    expect(APP_SDK).toContain('call("aggregate"');
  });

  it("opts into reference label expansion", () => {
    expect(APP_SDK).toContain("expandRefs");
    expect(APP_SDK).toContain("expandRefs: opts.expandRefs === true");
  });

  it("exposes data-change subscriptions", () => {
    expect(APP_SDK).toContain("onDataChange");
    expect(APP_SDK).toContain("octop:data-changed");
    expect(APP_SDK).toContain('data.type === "data-changed"');
  });

  it("exposes declared external services", () => {
    expect(APP_SDK).toContain("service: function");
    expect(APP_SDK).toContain('call("service"');
    expect(APP_SDK).toContain('call("serviceDetailed"');
    expect(APP_SDK).toContain('call("serviceImage"');
  });

  it("exposes external write, upload, and media helpers", () => {
    expect(APP_SDK).toContain('call("serviceInvoke"');
    expect(APP_SDK).toContain('call("serviceOperation"');
    expect(APP_SDK).toContain('call("serviceResolveOperation"');
    expect(APP_SDK).toContain('call("serviceUploadStart"');
    expect(APP_SDK).toContain('call("serviceUploadChunk"');
    expect(APP_SDK).toContain('call("serviceUploadFinish"');
    expect(APP_SDK).toContain('call("serviceMediaToken"');
    expect(APP_SDK).toContain("idempotencyKey");
    expect(APP_SDK).toContain("confirmationToken");
    expect(APP_SDK).toContain("mediaUrl: function");
  });

  it("exposes the event inbox", () => {
    expect(APP_SDK).toContain('call("events"');
    expect(APP_SDK).toContain('call("ackEvents"');
  });

  it("exposes outbound event emission", () => {
    expect(APP_SDK).toContain("emitEvent: function");
    expect(APP_SDK).toContain('call("emitEvent"');
    expect(APP_SDK).toContain("client_event_id");
  });

  it("exposes artifact list, metadata and load helpers", () => {
    expect(APP_SDK).toContain("artifacts: {");
    expect(APP_SDK).toContain('call("artifacts"');
    expect(APP_SDK).toContain('call("artifactMeta"');
    expect(APP_SDK).toContain('call("artifact"');
    expect(APP_SDK).toContain("artifactId");
  });

  it("exposes assets, scene and engine helpers", () => {
    expect(APP_SDK).toContain("assets: {");
    expect(APP_SDK).toContain('call("scene"');
    expect(APP_SDK).toContain("engine: {");
    expect(APP_SDK).toContain("__OCTOP_ENGINE__");
    expect(APP_SDK).toContain("mount: function");
  });

  it("exposes device, viewport, input and render tier helpers", () => {
    expect(APP_SDK).toContain("device: device");
    expect(APP_SDK).toContain("viewport: {");
    expect(APP_SDK).toContain("onResize: function");
    expect(APP_SDK).toContain("onVisibility: function");
    expect(APP_SDK).toContain("input: {");
    expect(APP_SDK).toContain("render: {");
    expect(APP_SDK).toContain("requestTier: function");
    expect(APP_SDK).toContain("onTierChange: function");
    expect(APP_SDK).toContain("__OCTOP_RENDER__");
  });
});

describe("APP_SDK render tier fallback", () => {
  it("uses the declared 2.5D fallback when WebGL2 is unavailable", () => {
    type TestWindow = Window & {
      __OCTOP_RENDER__?: unknown;
      __OCTOP_DEVICE__?: unknown;
      octopApp?: { render: { tier: () => string } };
    };
    const w = window as TestWindow;
    w.__OCTOP_RENDER__ = {
      default: "webgl2",
      tiers: ["html2d", "svg2.5d", "webgl2"],
      fallback: "svg2.5d",
      quality: { mobile: "medium" },
    };
    w.__OCTOP_DEVICE__ = {
      platform: "mobile",
      layout: "compact",
      input: ["pointer", "touch"],
      dpr: 3,
      viewport: { width: 390, height: 844 },
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      gpu: { webgl2: false, webgpu: false, maxTextureSize: 0 },
      renderTier: "html2d",
      quality: "medium",
    };
    try {
      new Function(APP_SDK)();
      expect(w.octopApp?.render.tier()).toBe("svg2.5d");
    } finally {
      delete w.octopApp;
      delete w.__OCTOP_RENDER__;
      delete w.__OCTOP_DEVICE__;
    }
  });
});

describe("APP_SDK app events", () => {
  it("delivers forwarded app_event frames through onEvent", () => {
    type TestWindow = Window & {
      __OCTOP_RENDER__?: unknown;
      __OCTOP_DEVICE__?: unknown;
      octopApp?: {
        onEvent: (callback: (detail: unknown) => void) => () => void;
      };
    };
    const w = window as TestWindow;
    w.__OCTOP_RENDER__ = {
      default: "html2d",
      tiers: ["html2d"],
      fallback: "html2d",
    };
    w.__OCTOP_DEVICE__ = {
      platform: "pc",
      layout: "expanded",
      input: ["pointer", "keyboard"],
      dpr: 1,
      viewport: { width: 1440, height: 900 },
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      gpu: { webgl2: false, webgpu: false, maxTextureSize: 0 },
      renderTier: "html2d",
      quality: "medium",
    };
    try {
      new Function(APP_SDK)();
      const seen: unknown[] = [];
      const off = w.octopApp?.onEvent((detail) => seen.push(detail));
      const detail = {
        type: "app_event",
        app_id: "app_1",
        event_id: "evt_1",
        event_type: "order.created",
        summary: "new order",
      };
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { source: "octop-app-host", type: "app-event", data: detail },
        }),
      );
      expect(seen).toEqual([detail]);
      off?.();
    } finally {
      delete w.octopApp;
      delete w.__OCTOP_RENDER__;
      delete w.__OCTOP_DEVICE__;
    }
  });
});

describe("WEBRTC_FREEZE", () => {
  it("parses as JavaScript", () => {
    expect(() => new Function(WEBRTC_FREEZE)).not.toThrow();
  });

  it("blocks WebRTC and the frame constructors", () => {
    expect(WEBRTC_FREEZE).toContain("RTCPeerConnection");
    expect(WEBRTC_FREEZE).toContain("webkitRTCPeerConnection");
    expect(WEBRTC_FREEZE).toContain("HTMLIFrameElement");
    expect(WEBRTC_FREEZE).toContain("ShadowRoot");
    expect(WEBRTC_FREEZE).toContain("MutationObserver");
    expect(WEBRTC_FREEZE).toContain("setHTMLUnsafe");
    expect(WEBRTC_FREEZE).toContain("execCommand");
    expect(WEBRTC_FREEZE).toContain("Worker");
    expect(WEBRTC_FREEZE).toContain("WebTransport");
    expect(WEBRTC_FREEZE).toContain("serviceWorker");
  });
});

describe("hasEmbeddedFrame", () => {
  it("detects static frame and plugin tags", () => {
    expect(hasEmbeddedFrame("<iframe></iframe>")).toBe(true);
    expect(hasEmbeddedFrame("<object data='x'></object>")).toBe(true);
    expect(hasEmbeddedFrame("<p>ok</p>")).toBe(false);
  });
});

describe("buildSrcDoc", () => {
  it("refuses an old app with a static frame", () => {
    const doc = buildSrcDoc("<iframe srcdoc='x'></iframe>");
    expect(doc).toContain("embeds a frame");
    expect(doc).not.toContain("<iframe");
  });

  it("puts the freeze before every app script and keeps html attributes", () => {
    const doc = buildSrcDoc(
      `<!doctype html><html lang="zh" class="x"><head><script id="app">1</script></head><body></body></html>`,
    );

    const freezeAt = doc.indexOf("RTCPeerConnection");
    const appAt = doc.indexOf('<script id="app">');
    expect(freezeAt).toBeGreaterThan(-1);
    expect(appAt).toBeGreaterThan(-1);
    expect(freezeAt).toBeLessThan(appAt);
    expect(doc).toContain('<html lang="zh" class="x">');
    expect(doc.match(/<!doctype/gi)).toHaveLength(1);
  });

  it("puts the freeze before a script that precedes <head>", () => {
    const doc = buildSrcDoc(
      `<script id="early">1</script><html><head></head><body></body></html>`,
    );
    expect(doc.indexOf("RTCPeerConnection")).toBeLessThan(
      doc.indexOf('<script id="early">'),
    );
  });

  it("injects the render profile and device before the app script", () => {
    const doc = buildSrcDoc(
      `<html><head><script id="app">1</script></head><body></body></html>`,
      {
        render: {
          default: "svg2.5d",
          tiers: ["html2d", "svg2.5d"],
          fallback: "html2d",
        },
      },
    );
    expect(doc).toContain("window.__OCTOP_RENDER__=");
    expect(doc).toContain('"svg2.5d"');
    expect(doc).toContain("window.__OCTOP_DEVICE__=");
    expect(doc.indexOf("__OCTOP_RENDER__")).toBeLessThan(
      doc.indexOf('<script id="app">'),
    );
  });

  it("injects the host 3D runtime only for 3D render tiers", () => {
    const plain = buildSrcDoc("<html><head></head><body></body></html>", {
      render: { default: "html2d", tiers: ["html2d"], fallback: "html2d" },
    });
    expect(plain).not.toContain("GLB loader is unavailable");
    const scene = buildSrcDoc("<html><head></head><body></body></html>", {
      render: {
        default: "webgl2",
        tiers: ["html2d", "webgl2"],
        fallback: "html2d",
      },
    });
    expect(scene).toContain("GLB loader is unavailable");
    expect(scene).toContain("THREE");
  });

  it("escapes angle brackets in injected JSON", () => {
    const doc = buildSrcDoc("<html><head></head><body></body></html>", {
      render: {
        default: "html2d",
        tiers: ["html2d"],
        fallback: "html2d",
        assets: ["</script><script>alert(1)</script>"],
      },
    });
    expect(doc).not.toContain("</script><script>alert(1)</script>");
    expect(doc).toContain("\\u003c/script");
  });

  it("normalizes app scrollbars and overscroll", () => {
    const doc = buildSrcDoc("<html><head></head><body></body></html>");

    expect(doc).toContain("overscroll-behavior: none");
    expect(doc).toContain("::-webkit-scrollbar-track");
    expect(doc).toContain("background: var(--bg");
    expect(doc).toContain("scrollbar-color");
  });
});
