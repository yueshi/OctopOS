import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";

import type { AgentSummary } from "../core/api/types";
import { useAuth } from "../features/auth";
import { color } from "../theme";

/**
 * Expert avatar: `icon_url` (uploaded raster or built-in SVG) with the
 * name-initial circle as the loading/failure fallback.
 *
 * The JWT is only attached to same-server URLs — external SkillHub icons never
 * see the token.
 */
export function AgentAvatar({
  agent,
  size = 44,
  cornerRadius,
}: {
  agent: AgentSummary;
  size?: number;
  /** Defaults to a circle; pass e.g. 14 for the WeChat-style rounded square. */
  cornerRadius?: number;
}) {
  const { baseUrl, token } = useAuth();
  const [failed, setFailed] = useState(false);

  const iconUrl = agent.icon_url?.trim() ?? "";
  const absolute = iconUrl
    ? /^https?:\/\//i.test(iconUrl)
      ? iconUrl
      : baseUrl
        ? `${baseUrl}${iconUrl}`
        : ""
    : "";
  const sameServer = !!absolute && !!baseUrl && absolute.startsWith(baseUrl);
  const headers =
    sameServer && token ? { Authorization: `Bearer ${token}` } : undefined;

  useEffect(() => {
    setFailed(false);
  }, [absolute]);

  const initial = (agent.name || "?").slice(0, 1);

  return (
    <View
      style={[
        styles.box,
        { width: size, height: size, borderRadius: cornerRadius ?? size / 2 },
      ]}
    >
      <Text style={[styles.letter, { fontSize: size * 0.4 }]}>{initial}</Text>
      {absolute && !failed ? (
        <Image
          source={{ uri: absolute, headers }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={120}
          onError={() => setFailed(true)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    backgroundColor: color.tealSoft,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  letter: { color: color.teal, fontWeight: "600" },
});
