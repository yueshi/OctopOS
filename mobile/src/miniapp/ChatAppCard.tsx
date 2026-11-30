import { Pressable, StyleSheet, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";

import type { HttpClient } from "../core/api/http";
import { color, radius } from "../theme";
import { AppIcon } from "./AppIcon";
import type { AppCardData } from "./appCard";
import type { MiniAppLaunch } from "./types";

/**
 * Card for an `app_card` tool result inside a chat message. Tapping it opens
 * the MiniApp in the in-conversation overlay.
 */
export function ChatAppCard({
  card,
  httpClient,
  scopeKey,
  onOpen,
}: {
  card: AppCardData;
  httpClient: HttpClient;
  scopeKey: string;
  onOpen: (app: MiniAppLaunch) => void;
}) {
  const ready = card.has_html !== false;
  return (
    <Pressable
      style={({ pressed }) => [
        styles.card,
        pressed && ready ? styles.pressed : null,
      ]}
      disabled={!ready}
      onPress={() => onOpen(card)}
      accessibilityRole="button"
      accessibilityLabel={`打开小程序 ${card.name}`}
    >
      <AppIcon
        app={{
          app_id: card.app_id,
          name: card.name,
          has_preview: card.has_preview === true,
        }}
        httpClient={httpClient}
        scopeKey={scopeKey}
        size={46}
      />
      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={1}>
          {card.name}
        </Text>
        {card.description ? (
          <Text style={styles.description} numberOfLines={2}>
            {card.description}
          </Text>
        ) : null}
        <Text style={styles.meta}>
          {ready ? "小程序 · 点击打开" : "界面生成中，稍后可打开"}
          {typeof card.row_count === "number" ? ` · ${card.row_count} 行数据` : ""}
        </Text>
      </View>
      {ready ? (
        <Ionicons name="chevron-forward" size={18} color={color.faint} />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 4,
    padding: 10,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.surfaceMuted,
  },
  pressed: { opacity: 0.82 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontSize: 14, fontWeight: "600", color: color.ink },
  description: { fontSize: 12, lineHeight: 17, color: color.textSecondary },
  meta: { fontSize: 11, color: color.muted },
});
