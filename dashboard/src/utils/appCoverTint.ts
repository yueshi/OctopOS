/**
 * Deterministic gradient tint for an app-like seed (MiniApp id or a
 * `plugin:app` key). Shared by MiniApp fallback covers and plugin panel
 * covers so both families read as the same visual language.
 */
export function appCoverTint(seed: string): string {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const hue = (hash >>> 0) % 360;
  return `linear-gradient(145deg, hsl(${hue} 76% 60%), hsl(${
    (hue + 42) % 360
  } 70% 46%))`;
}
