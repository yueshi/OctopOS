import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { SafeAreaView } from "react-native-safe-area-context";

import type { AgentArtifact } from "../../core/api/artifacts";
import { useAuth } from "../../features/auth";
import { openAttachmentFile } from "../../features/attachments";
import { color, radius } from "../../theme";
import { threadTime } from "../../utils/thread-time";
import {
  ARTIFACT_KIND_LABEL,
  ARTIFACT_KIND_ORDER,
  artifactKind,
  buildArtifactView,
  type ArtifactFilter,
  type ArtifactKind,
} from "./artifactGroups";

const KIND_ICON: Record<
  ArtifactKind,
  keyof typeof Ionicons.glyphMap
> = {
  doc: "document-text-outline",
  sheet: "grid-outline",
  image: "image-outline",
  media: "play-circle-outline",
  other: "document-attach-outline",
};

const FILTERS: { key: ArtifactFilter; label: string }[] = [
  { key: "all", label: "全部" },
  ...ARTIFACT_KIND_ORDER.map((kind) => ({
    key: kind,
    label: ARTIFACT_KIND_LABEL[kind],
  })),
];

/** Parent folder shown under a file name; root-level files say 根目录. */
function parentDir(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  if (index > 0) {
    return normalized.slice(0, index);
  }
  return index === 0 ? "/" : "根目录";
}

function metaFor(item: AgentArtifact): string {
  const place = item.in_workspace ? parentDir(item.path) : "外部路径";
  const date = threadTime(item.last_active);
  return date ? `${place} · ${date}` : place;
}

/** Files generated in this conversation; grouped by type, searchable. */
export function ArtifactDrawer({
  visible,
  onClose,
  artifacts,
  agentId,
}: {
  visible: boolean;
  onClose: () => void;
  artifacts: readonly AgentArtifact[];
  agentId: string;
}) {
  const { baseUrl, token } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ArtifactFilter>("all");

  const view = useMemo(
    () => buildArtifactView(artifacts, query, filter),
    [artifacts, filter, query],
  );

  // Reopening starts clean instead of inheriting the last search/filter.
  useEffect(() => {
    if (!visible) {
      setQuery("");
      setFilter("all");
    }
  }, [visible]);

  const openArtifact = async (artifact: AgentArtifact) => {
    const key = `${artifact.agent_id}:${artifact.path}`;
    if (busy) {
      return;
    }
    setBusy(key);
    try {
      const kind = artifactKind(artifact.name || artifact.path);
      await openAttachmentFile({
        attachment: {
          type:
            kind === "image"
              ? "image"
              : kind === "media"
                ? "video"
                : "file",
          workspace_path: artifact.path,
          filename: artifact.name,
        },
        agentId: artifact.agent_id || agentId,
        baseUrl: baseUrl ?? "",
        token,
      });
    } catch (err) {
      Alert.alert(
        "无法打开文件",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setBusy(null);
    }
  };

  const resetFilters = () => {
    setQuery("");
    setFilter("all");
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        <View style={styles.header}>
          <Ionicons name="folder-open-outline" size={18} color={color.teal} />
          <Text style={styles.title}>本会话文件</Text>
          <Text style={styles.count}>{view.total}</Text>
          <Pressable
            onPress={onClose}
            style={styles.close}
            accessibilityLabel="关闭文件列表"
          >
            <Ionicons name="close" size={20} color={color.ink} />
          </Pressable>
        </View>

        {artifacts.length === 0 ? (
          <Text style={styles.empty}>本会话还没有生成文件</Text>
        ) : (
          <>
            <View style={styles.toolbar}>
              <View style={styles.searchWrap}>
                <Ionicons name="search-outline" size={17} color={color.faint} />
                <TextInput
                  style={styles.searchInput}
                  value={query}
                  onChangeText={setQuery}
                  placeholder="搜索文件名或路径"
                  placeholderTextColor={color.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                />
                {query ? (
                  <Pressable
                    onPress={() => setQuery("")}
                    hitSlop={8}
                    accessibilityLabel="清空搜索"
                  >
                    <Ionicons
                      name="close-circle"
                      size={17}
                      color={color.disabled}
                    />
                  </Pressable>
                ) : null}
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filters}
              >
                {FILTERS.map((item) => {
                  const active = filter === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      onPress={() => setFilter(item.key)}
                      style={[styles.chip, active && styles.chipActive]}
                      accessibilityLabel={`筛选 ${item.label} ${view.counts[item.key]}`}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          active && styles.chipTextActive,
                        ]}
                      >
                        {item.label} {view.counts[item.key]}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>

            {view.sections.length === 0 ? (
              <View style={styles.noMatch}>
                <Ionicons
                  name="file-tray-outline"
                  size={32}
                  color={color.faint}
                />
                <Text style={styles.noMatchTitle}>没有匹配的文件</Text>
                <Pressable style={styles.reset} onPress={resetFilters}>
                  <Text style={styles.resetText}>清空筛选</Text>
                </Pressable>
              </View>
            ) : (
              <ScrollView
                style={styles.fill}
                contentContainerStyle={styles.list}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
              >
                {view.sections.map((section) => (
                  <View key={section.kind} style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <Ionicons
                        name={KIND_ICON[section.kind]}
                        size={14}
                        color={color.muted}
                      />
                      <Text style={styles.sectionTitle}>{section.title}</Text>
                      <Text style={styles.sectionCount}>
                        {section.data.length}
                      </Text>
                    </View>
                    <View style={styles.card}>
                      {section.data.map((item, index) => {
                        const key = `${item.agent_id}:${item.path}`;
                        const last = index === section.data.length - 1;
                        return (
                          <Pressable
                            key={key}
                            style={[styles.row, last ? styles.rowLast : null]}
                            onPress={() => void openArtifact(item)}
                            disabled={busy !== null}
                            accessibilityLabel={`打开文件 ${item.name}`}
                          >
                            <View style={styles.icon}>
                              <Ionicons
                                name={KIND_ICON[section.kind]}
                                size={20}
                                color={color.teal}
                              />
                            </View>
                            <View style={styles.body}>
                              <View style={styles.nameRow}>
                                <Text style={styles.name} numberOfLines={1}>
                                  {item.name}
                                </Text>
                                {item.agent_id && item.agent_id !== agentId ? (
                                  <Text style={styles.team}>团队</Text>
                                ) : null}
                              </View>
                              <Text
                                style={styles.meta}
                                numberOfLines={1}
                                ellipsizeMode="middle"
                              >
                                {metaFor(item)}
                              </Text>
                            </View>
                            {busy === key ? (
                              <ActivityIndicator
                                size="small"
                                color={color.teal}
                              />
                            ) : (
                              <Ionicons
                                name="download-outline"
                                size={18}
                                color={color.faint}
                              />
                            )}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </ScrollView>
            )}
          </>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  title: { fontSize: 16, fontWeight: "600", color: color.ink },
  count: {
    fontSize: 11,
    color: color.muted,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.chip,
    overflow: "hidden",
  },
  close: { marginLeft: "auto", padding: 4 },
  toolbar: { paddingHorizontal: 12, paddingTop: 10 },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: radius.control,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  searchInput: { flex: 1, fontSize: 14, color: color.ink },
  filters: { paddingVertical: 10, gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.chip,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  chipActive: { backgroundColor: color.teal, borderColor: color.teal },
  chipText: { fontSize: 12, color: color.textSecondary },
  chipTextActive: { color: color.white, fontWeight: "600" },
  fill: { flex: 1 },
  list: { paddingHorizontal: 12, paddingBottom: 32 },
  section: { marginBottom: 14 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  sectionTitle: { fontSize: 12, color: color.muted },
  sectionCount: { fontSize: 11, color: color.faint },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  rowLast: { borderBottomWidth: 0 },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.tealSoft,
  },
  body: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 14, fontWeight: "500", color: color.ink },
  team: {
    fontSize: 9,
    color: color.muted,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
    overflow: "hidden",
  },
  meta: { marginTop: 2, fontSize: 11, color: color.muted },
  empty: {
    marginTop: 48,
    textAlign: "center",
    fontSize: 13,
    color: color.muted,
  },
  noMatch: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  noMatchTitle: {
    marginTop: 10,
    fontSize: 14,
    fontWeight: "500",
    color: color.inkSecondary,
  },
  reset: {
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  resetText: { color: color.white, fontSize: 13, fontWeight: "600" },
});
