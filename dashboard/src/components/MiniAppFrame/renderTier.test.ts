import { describe, expect, it } from "vitest";

import {
  type DeviceInfo,
  chooseRenderTier,
  normalizeRenderProfile,
} from "./renderTier";

function device(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    platform: "pc",
    layout: "expanded",
    input: ["pointer", "keyboard"],
    dpr: 2,
    viewport: { width: 1440, height: 900 },
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    gpu: { webgl2: true, webgpu: false, maxTextureSize: 8192 },
    renderTier: "html2d",
    quality: "medium",
    ...overrides,
  };
}

describe("normalizeRenderProfile", () => {
  it("defaults legacy apps to html2d", () => {
    expect(normalizeRenderProfile(undefined)).toMatchObject({
      default: "html2d",
      tiers: ["html2d"],
      fallback: "html2d",
    });
  });

  it("drops unknown tiers and keeps a valid fallback", () => {
    const profile = normalizeRenderProfile({
      default: "webgl2",
      tiers: ["html2d", "webgl2", "native3d" as never],
      fallback: "webgl2",
    });
    expect(profile.tiers).toEqual(["html2d", "webgl2"]);
    expect(profile.fallback).toBe("html2d");
  });
});

describe("chooseRenderTier", () => {
  it("keeps a supported default", () => {
    const profile = normalizeRenderProfile({
      default: "webgl2",
      tiers: ["html2d", "webgl2"],
      fallback: "html2d",
    });
    expect(chooseRenderTier(profile, device())).toBe("webgl2");
  });

  it("degrades webgl2 to the declared fallback when WebGL2 is unavailable", () => {
    const profile = normalizeRenderProfile({
      default: "webgl2",
      tiers: ["html2d", "webgl2"],
      fallback: "html2d",
    });
    expect(
      chooseRenderTier(
        profile,
        device({ gpu: { webgl2: false, webgpu: false, maxTextureSize: 0 } }),
      ),
    ).toBe("html2d");
  });

  it("degrades webgpu to webgl2 before the app fallback", () => {
    const profile = normalizeRenderProfile({
      default: "webgpu",
      tiers: ["html2d", "webgl2", "webgpu"],
      fallback: "html2d",
    });
    expect(chooseRenderTier(profile, device())).toBe("webgl2");
  });

  it("uses the app 2.5D view on devices without WebGL2", () => {
    const profile = normalizeRenderProfile({
      default: "webgl2",
      tiers: ["svg2.5d", "webgl2"],
      fallback: "svg2.5d",
    });
    expect(
      chooseRenderTier(
        profile,
        device({ gpu: { webgl2: false, webgpu: false, maxTextureSize: 0 } }),
      ),
    ).toBe("svg2.5d");
  });

  it("prefers the declared 2.5D fallback even when the profile also lists html2d", () => {
    const profile = normalizeRenderProfile({
      default: "webgl2",
      tiers: ["html2d", "svg2.5d", "webgl2"],
      fallback: "svg2.5d",
    });
    expect(
      chooseRenderTier(
        profile,
        device({ gpu: { webgl2: false, webgpu: false, maxTextureSize: 0 } }),
      ),
    ).toBe("svg2.5d");
  });

  it("degrades webgpu to the declared fallback when neither GPU tier is available", () => {
    const profile = normalizeRenderProfile({
      default: "webgpu",
      tiers: ["html2d", "svg2.5d", "webgpu"],
      fallback: "svg2.5d",
    });
    expect(
      chooseRenderTier(
        profile,
        device({ gpu: { webgl2: false, webgpu: false, maxTextureSize: 0 } }),
      ),
    ).toBe("svg2.5d");
  });
});
