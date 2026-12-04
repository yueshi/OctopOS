import type { Plugin } from "vite";

/**
 * `mdast-util-gfm-autolink-literal` (pulled in by `remark-gfm`) matches bare
 * e-mail addresses with a lookbehind literal:
 *
 *   /(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu
 *
 * JavaScriptCore older than 16.4 cannot parse lookbehind at all — it reports
 * "Invalid regular expression: invalid group specifier name" — so the whole
 * markdown chunk fails to parse and the SPA dies on its error boundary. That
 * engine ships with WebKitGTK 2.38 (Deepin 20.9), which the desktop shell
 * embeds.
 *
 * The lookbehind is redundant: `findEmail()` already drops matches whose
 * previous character is not whitespace/punctuation through `previous()`, so
 * dropping it links exactly the same addresses.
 */
export function patchGfmAutolinkLookbehind(): Plugin {
  const lookbehind =
    "/(?<=^|\\s|\\p{P}|\\p{S})([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu";
  const withoutLookbehind = "/([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu";
  return {
    name: "octop-patch-gfm-autolink-lookbehind",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("mdast-util-gfm-autolink-literal")) return;
      if (!code.includes(lookbehind)) return;
      return { code: code.replace(lookbehind, withoutLookbehind), map: null };
    },
  };
}
