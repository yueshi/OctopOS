/**
 * CSP for the agent-generated app iframe.
 *
 * Inline CSS/JS is required (apps are single-file HTML). Remote scripts,
 * styles, images, fonts and media are blocked so page code cannot exfiltrate
 * rows through image beacons or CDN scripts; `connect-src 'none'` alone would
 * not stop those. The iframe is also sandboxed without `allow-same-origin`, so
 * it never sees the dashboard JWT.
 *
 * `object-src 'none'` closes the plugin channel. Do **not** put an explicit
 * `frame-src 'none'` in this policy: Chrome refuses to create the app's own
 * srcdoc frame when the app document declares it, leaving a blank page.
 * `default-src 'none'` still implies no nested frames, and the wrapper carries
 * the explicit navigation ban.
 */
export const APP_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; img-src data: blob:; " +
  "font-src data:; media-src data: blob:; connect-src 'none'; " +
  "base-uri 'none'; form-action 'none'; object-src 'none'";

/**
 * CSP for the wrapper document that hosts the app frame.
 *
 * A srcdoc child inherits its embedder's policy, so the wrapper must allow
 * everything the app itself needs (data: images, fonts, media) *in addition
 * to* denying navigation.
 *
 * The wrapper is our own fixed markup; the app never sees it. Its `frame-src`
 * is what actually stops the app from navigating itself away: a nested frame's
 * own navigation is checked against the *embedder's* `frame-src`, so the
 * wrapper denies it while the dashboard page (which embeds the wrapper) stays
 * free to load it.
 */
export const WRAPPER_CSP = `${APP_CSP}; frame-src 'none'`;

/**
 * Extend the app CSP with same-origin media path prefixes.
 *
 * The sandbox iframe is an opaque origin, so `'self'` never matches; each
 * prefix must be written as a full origin + path. Invalid paths are dropped
 * rather than broadening the policy.
 *
 * RN adaptation: the origin is an explicit parameter because React Native has
 * no `window.location`. The dashboard copy reads `window.location.origin`.
 */
export function buildAppCsp(
  mediaPaths: readonly string[] = [],
  origin: string = typeof window === "undefined" ? "" : (window.location?.origin ?? ""),
): string {
  const sources = mediaPaths
    .filter((path) => {
      if (!path.startsWith("/") || !path.endsWith("/")) return false;
      if (path.includes("..") || path.includes(";") || /\s/.test(path))
        return false;
      return true;
    })
    .map((path) => `${origin}${path}`);
  if (sources.length === 0) return APP_CSP;
  const joined = sources.join(" ");
  return APP_CSP.replace(
    "img-src data: blob:;",
    `img-src data: blob: ${joined};`,
  ).replace("media-src data: blob:;", `media-src data: blob: ${joined};`);
}

export function buildWrapperCsp(
  mediaPaths: readonly string[] = [],
  origin?: string,
): string {
  return `${buildAppCsp(mediaPaths, origin)}; frame-src 'none'`;
}
