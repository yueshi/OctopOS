import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Image } from "expo-image";

import type { PendingAttachment } from "../../core/api/attachments";
import { color } from "../../theme";

/** Composer chips above the input: thumbnail/icon, upload state, remove. */
export function AttachmentTray({
  items,
  onRemove,
  onRetry,
}: {
  items: readonly PendingAttachment[];
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  if (items.length === 0) {
    return null;
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      style={styles.tray}
    >
      {items.map((item) => (
        <View key={item.id} style={styles.item}>
          <Pressable
            style={styles.preview}
            disabled={item.status !== "failed"}
            onPress={() => onRetry(item.id)}
            accessibilityLabel={
              item.status === "failed" ? `重试上传 ${item.filename}` : item.filename
            }
          >
            {item.kind === "image" ? (
              <Image
                source={{ uri: item.uri }}
                style={styles.thumb}
                contentFit="cover"
              />
            ) : (
              <View style={styles.fileIcon}>
                <Ionicons
                  name="document-text-outline"
                  size={24}
                  color={color.teal}
                />
              </View>
            )}
            {item.status === "uploading" ? (
              <View style={styles.stateOverlay}>
                <ActivityIndicator size="small" color={color.white} />
              </View>
            ) : null}
            {item.status === "failed" ? (
              <View style={styles.failedOverlay}>
                <Ionicons name="refresh" size={18} color={color.white} />
              </View>
            ) : null}
          </Pressable>
          <Pressable
            style={styles.remove}
            onPress={() => onRemove(item.id)}
            hitSlop={6}
            accessibilityLabel={`移除 ${item.filename}`}
          >
            <Ionicons name="close" size={12} color={color.white} />
          </Pressable>
          <Text style={styles.name} numberOfLines={1}>
            {item.filename}
          </Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  tray: { maxHeight: 104, backgroundColor: color.surface },
  row: {
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 4,
    gap: 10,
  },
  item: { width: 68, alignItems: "center" },
  preview: {
    width: 64,
    height: 64,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: color.surfaceMuted,
  },
  thumb: { width: "100%", height: "100%" },
  fileIcon: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stateOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  failedOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(180,35,24,0.55)",
  },
  remove: {
    position: "absolute",
    top: -4,
    right: 0,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(31,31,28,0.72)",
  },
  name: {
    marginTop: 3,
    width: 68,
    fontSize: 10.5,
    color: color.muted,
    textAlign: "center",
  },
});
