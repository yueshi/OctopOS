import type { RenderProfile, RenderTier } from "../../api/modules/apps";

export type DevicePlatform = "pc" | "mobile" | "tablet";
export type DeviceLayout = "compact" | "regular" | "expanded";
export type QualityLevel = "low" | "medium" | "high";
export type QualityPlatform = "mobile" | "tablet" | "desktop";

export interface DeviceInfo {
  platform: DevicePlatform;
  layout: DeviceLayout;
  input: string[];
  dpr: number;
  viewport: { width: number; height: number };
  safeArea: { top: number; right: number; bottom: number; left: number };
  gpu: { webgl2: boolean; webgpu: boolean; maxTextureSize: number };
  renderTier: RenderTier;
  quality: QualityLevel;
}

const RENDER_TIERS: readonly RenderTier[] = [
  "html2d",
  "css3d",
  "svg2.5d",
  "webgl2",
  "webgpu",
];

const FALLBACK_TIERS: readonly RenderTier[] = ["html2d", "svg2.5d"];

function isTier(value: unknown): value is RenderTier {
  return (
    typeof value === "string" && RENDER_TIERS.includes(value as RenderTier)
  );
}

function safeArea(): DeviceInfo["safeArea"] {
  if (typeof document === "undefined") {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  try {
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;" +
      "padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);" +
      "padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);";
    document.documentElement.appendChild(probe);
    const style = window.getComputedStyle(probe);
    const value = {
      top: parseFloat(style.paddingTop) || 0,
      right: parseFloat(style.paddingRight) || 0,
      bottom: parseFloat(style.paddingBottom) || 0,
      left: parseFloat(style.paddingLeft) || 0,
    };
    probe.remove();
    return value;
  } catch {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
}

function detectGpu(): DeviceInfo["gpu"] {
  const gpu = {
    webgl2: false,
    webgpu: typeof navigator !== "undefined" && "gpu" in navigator,
    maxTextureSize: 0,
  };
  if (typeof document === "undefined") return gpu;
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2");
    if (context) {
      gpu.webgl2 = true;
      gpu.maxTextureSize =
        Number(context.getParameter(context.MAX_TEXTURE_SIZE)) || 0;
      context.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    // A blocked or unavailable WebGL context is a normal low-end outcome.
  }
  return gpu;
}

function matches(query: string): boolean {
  try {
    return typeof window !== "undefined" && window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

export function detectDevice(): DeviceInfo {
  const width = typeof window === "undefined" ? 0 : window.innerWidth;
  const height = typeof window === "undefined" ? 0 : window.innerHeight;
  const coarse = matches("(pointer: coarse)");
  const platform: DevicePlatform = coarse
    ? Math.min(width, height) >= 768
      ? "tablet"
      : "mobile"
    : "pc";
  const layout: DeviceLayout =
    width < 600 ? "compact" : width < 1024 ? "regular" : "expanded";
  const input: string[] = [];
  if (typeof window !== "undefined" && "PointerEvent" in window) {
    input.push("pointer");
  }
  if (
    typeof navigator !== "undefined" &&
    (navigator.maxTouchPoints > 0 || matches("(any-pointer: coarse)"))
  ) {
    input.push("touch");
  }
  if (!coarse) input.push("keyboard");
  if (typeof navigator !== "undefined" && "getGamepads" in navigator) {
    input.push("gamepad");
  }
  return {
    platform,
    layout,
    input,
    dpr: typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
    viewport: { width, height },
    safeArea: safeArea(),
    gpu: detectGpu(),
    renderTier: "html2d",
    quality: "medium",
  };
}

export interface NormalizedRenderProfile {
  default: RenderTier;
  tiers: RenderTier[];
  fallback: RenderTier;
  engine?: { name: string; version: string };
  quality: Partial<Record<QualityPlatform, QualityLevel>>;
  scene?: string;
  assets: string[];
}

export function normalizeRenderProfile(
  profile?: RenderProfile | null,
): NormalizedRenderProfile {
  const tiers = Array.isArray(profile?.tiers)
    ? profile.tiers.filter(isTier)
    : [];
  const requestedFallback = profile?.fallback;
  const fallback =
    isTier(requestedFallback) && FALLBACK_TIERS.includes(requestedFallback)
      ? requestedFallback
      : "html2d";
  const requestedDefault = profile?.default;
  const defaultTier =
    isTier(requestedDefault) && tiers.includes(requestedDefault)
      ? requestedDefault
      : "html2d";
  const normalizedTiers =
    tiers.length > 0 ? Array.from(new Set(tiers)) : [defaultTier];
  const quality: NormalizedRenderProfile["quality"] = {};
  for (const key of ["mobile", "tablet", "desktop"] as const) {
    const level = profile?.quality?.[key];
    if (level === "low" || level === "medium" || level === "high") {
      quality[key] = level;
    }
  }
  return {
    default: defaultTier,
    tiers: normalizedTiers,
    fallback: normalizedTiers.includes(fallback)
      ? fallback
      : normalizedTiers[0],
    engine:
      profile?.engine &&
      typeof profile.engine.name === "string" &&
      typeof profile.engine.version === "string"
        ? profile.engine
        : undefined,
    quality,
    scene: typeof profile?.scene === "string" ? profile.scene : undefined,
    assets: Array.isArray(profile?.assets)
      ? profile.assets.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
  };
}

function tierSupported(device: DeviceInfo, tier: RenderTier): boolean {
  if (tier === "webgl2") return device.gpu.webgl2;
  if (tier === "webgpu") return device.gpu.webgpu;
  return true;
}

export function chooseRenderTier(
  profile: NormalizedRenderProfile,
  device: DeviceInfo,
): RenderTier {
  let desired = profile.default;
  if (desired === "webgpu") {
    desired = device.gpu.webgpu
      ? "webgpu"
      : device.gpu.webgl2
        ? "webgl2"
        : profile.fallback;
  }
  if (desired === "webgl2" && !device.gpu.webgl2) desired = profile.fallback;
  if (!profile.tiers.includes(desired) || !tierSupported(device, desired)) {
    desired = profile.fallback;
  }
  if (!profile.tiers.includes(desired) || !tierSupported(device, desired)) {
    desired = "html2d";
  }
  return desired;
}

export function buildDeviceInfo(profile?: RenderProfile | null): DeviceInfo {
  const normalized = normalizeRenderProfile(profile);
  const device = detectDevice();
  device.renderTier = chooseRenderTier(normalized, device);
  const qualityKey = device.platform === "pc" ? "desktop" : device.platform;
  device.quality = normalized.quality[qualityKey] ?? "medium";
  return device;
}
