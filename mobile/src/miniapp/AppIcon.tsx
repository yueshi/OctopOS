import { useEffect, useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { SvgXml } from "react-native-svg";

import type { HttpClient } from "../core/api/http";
import { fetchPreviewSvg } from "./api";
import type { AppSummary } from "./types";

/** Only the fields needed to draw an icon; full summaries also satisfy it. */
export type AppIconApp = Pick<AppSummary, "app_id" | "name"> & {
  has_preview?: boolean;
};

const PREVIEW_CACHE = new Map<string, string | null>();

/** Brand-adjacent fallback tints: teal / jade / amber / clay / olive / slate / rust / iris. */
const BACKGROUNDS = [
  "#E7F4F2",
  "#EAF4EE",
  "#FBF1E2",
  "#F5EEE6",
  "#EDF2E9",
  "#EDF1F2",
  "#FBEDEA",
  "#F1EEF8",
];
const FOREGROUNDS = [
  "#0F766E",
  "#2F6F4F",
  "#9A5B13",
  "#8A6244",
  "#5B7042",
  "#45626B",
  "#B42318",
  "#6B5BA8",
];

function paletteIndex(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return hash % BACKGROUNDS.length;
}

function usePreviewSvg(
  app: AppIconApp,
  httpClient: HttpClient,
  scopeKey: string,
  cacheNonce: number,
): string | null | undefined {
  const cacheKey = `${scopeKey}:${cacheNonce}:${app.app_id}`;
  const [svg, setSvg] = useState<string | null | undefined>(() =>
    PREVIEW_CACHE.has(cacheKey) ? PREVIEW_CACHE.get(cacheKey) : undefined,
  );

  useEffect(() => {
    if (!app.has_preview || !httpClient || svg !== undefined) {
      return;
    }
    let cancelled = false;
    void fetchPreviewSvg(httpClient, app.app_id)
      .then((value) => {
        PREVIEW_CACHE.set(cacheKey, value);
        if (!cancelled) {
          setSvg(value);
        }
      })
      .catch(() => {
        PREVIEW_CACHE.set(cacheKey, null);
        if (!cancelled) {
          setSvg(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [app.app_id, app.has_preview, cacheKey, httpClient, svg]);

  return svg;
}

export function AppIcon({
  app,
  httpClient,
  scopeKey,
  cacheNonce = 0,
  size = 52,
}: {
  app: AppIconApp;
  httpClient: HttpClient;
  scopeKey: string;
  /** Bump to refetch previews (pull-to-refresh). */
  cacheNonce?: number;
  size?: number;
}) {
  const svg = usePreviewSvg(app, httpClient, scopeKey, cacheNonce);
  const index = paletteIndex(app.app_id);

  return (
    <View
      style={[
        styles.box,
        {
          width: size,
          height: size,
          borderRadius: size * 0.24,
          backgroundColor: BACKGROUNDS[index],
        },
      ]}
    >
      {svg ? (
        <SvgXml xml={svg} width={size} height={size} />
      ) : (
        <Text
          style={[
            styles.letter,
            { color: FOREGROUNDS[index], fontSize: size * 0.4 },
          ]}
        >
          {(app.name || "?").slice(0, 1)}
        </Text>
      )}
    </View>
  );
}

/**
 * Wide preview used by the in-chat app card (same 1200:630 cover as the
 * desktop card). Falls back to the app initial on the palette tint.
 */
export function AppCover({
  app,
  httpClient,
  scopeKey,
  cacheNonce = 0,
  style,
}: {
  app: AppIconApp;
  httpClient: HttpClient;
  scopeKey: string;
  cacheNonce?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const svg = usePreviewSvg(app, httpClient, scopeKey, cacheNonce);
  const index = paletteIndex(app.app_id);
  return (
    <View style={[styles.cover, { backgroundColor: BACKGROUNDS[index] }, style]}>
      {svg ? (
        <SvgXml xml={svg} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" />
      ) : (
        <Text style={[styles.coverLetter, { color: FOREGROUNDS[index] }]}>
          {(app.name || "?").slice(0, 1)}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  letter: { fontWeight: "600" },
  cover: {
    width: "100%",
    aspectRatio: 1200 / 630,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  coverLetter: { fontSize: 42, fontWeight: "600" },
});
