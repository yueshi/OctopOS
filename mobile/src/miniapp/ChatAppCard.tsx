import { Pressable, StyleSheet, Text, View } from "react-native";

import type { HttpClient } from "../core/api/http";
import { color, radius } from "../theme";
import { AppCover } from "./AppIcon";
import type { AppCardData } from "./appCard";
import type { MiniAppLaunch } from "./types";

/**
 * The in-chat MiniApp card, matching the desktop `AppCard`: cover preview,
 * name + row count, description and a full-width open action. Tapping the
 * card opens the app in the in-conversation overlay.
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
      <AppCover
        app={{
          app_id: card.app_id,
          name: card.name,
          has_preview: card.has_preview === true,
        }}
        httpClient={httpClient}
        scopeKey={scopeKey}
        style={styles.cover}
      />
      <View style={styles.body}>
        <View style={styles.titleRow}>
          <Text style={styles.name} numberOfLines={1}>
            {card.name}
          </Text>
          {typeof card.row_count === "number" ? (
            <Text style={styles.rows}>{card.row_count} 行</Text>
          ) : null}
        </View>
        {card.description ? (
          <Text style={styles.description} numberOfLines={2}>
            {card.description}
          </Text>
        ) : null}
        <View style={[styles.openBar, !ready && styles.openBarDisabled]}>
          <Text style={[styles.openText, !ready && styles.openTextDisabled]}>
            {ready ? "打开小程序" : "界面生成中"}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: "100%",
    marginVertical: 4,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.surface,
    overflow: "hidden",
  },
  pressed: { opacity: 0.86 },
  cover: {
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  body: { padding: 12, gap: 6 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flexShrink: 1, fontSize: 15, fontWeight: "600", color: color.ink },
  rows: {
    marginLeft: "auto",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.chip,
    overflow: "hidden",
    fontSize: 11,
    color: color.muted,
    backgroundColor: color.surfaceMuted,
  },
  description: { fontSize: 12, lineHeight: 18, color: color.textSecondary },
  openBar: {
    marginTop: 2,
    height: 36,
    borderRadius: radius.control,
    backgroundColor: color.teal,
    alignItems: "center",
    justifyContent: "center",
  },
  openBarDisabled: { backgroundColor: color.surfaceMuted },
  openText: { fontSize: 13, fontWeight: "600", color: color.white },
  openTextDisabled: { color: color.muted },
});
