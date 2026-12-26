import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  FileCheckpointsApi,
  type TurnSummary,
} from "../../core/api/fileCheckpoints";
import type { TurnAttachment } from "../../core/api/types";
import { useAuth } from "../../features/auth";
import { openAttachmentFile } from "../../features/attachments";
import { color, radius } from "../../theme";

const MAX_DIFF_LINES = 2000;

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

function fileType(name: string): TurnAttachment["type"] {
  if (/\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) return "image";
  if (/\.(?:mp4|mov|webm|m4v)$/i.test(name)) return "video";
  if (/\.(?:mp3|wav|m4a|aac|ogg|flac)$/i.test(name)) return "audio";
  return "file";
}

function iconFor(type: TurnAttachment["type"]): keyof typeof Ionicons.glyphMap {
  if (type === "image") return "image-outline";
  if (type === "video") return "videocam-outline";
  if (type === "audio") return "musical-notes-outline";
  return "document-text-outline";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Files this reply wrote/edited, with diff and rewind when checkpoints exist. */
export function EditedFilesCard({
  paths,
  agentId,
  threadId,
  messageId,
  onReverted,
}: {
  paths: readonly string[];
  agentId: string;
  threadId: string | null;
  messageId: string | null;
  onReverted?: () => void;
}) {
  const { baseUrl, token, httpClient } = useAuth();
  const checkpoints = useMemo(
    () => new FileCheckpointsApi(httpClient),
    [httpClient],
  );
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [summary, setSummary] = useState<TurnSummary | null>(null);
  const [locallyReverted, setLocallyReverted] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [diffState, setDiffState] = useState<{
    path: string;
    diff: string | null;
    loading: boolean;
  } | null>(null);

  useEffect(() => {
    if (!threadId || !messageId) {
      return;
    }
    let cancelled = false;
    void checkpoints
      .summary(agentId, threadId, messageId)
      .then((value) => {
        if (!cancelled) {
          setSummary(value);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSummary(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, checkpoints, messageId, threadId]);

  if (paths.length === 0) {
    return null;
  }
  const reverted = locallyReverted || summary?.reverted === true;
  const stats = new Map(summary?.files.map((file) => [file.path, file]));

  const open = async (path: string) => {
    if (busy) {
      return;
    }
    setBusy(path);
    try {
      const name = basename(path);
      await openAttachmentFile({
        attachment: {
          type: fileType(name),
          workspace_path: path,
          filename: name,
        },
        agentId,
        baseUrl: baseUrl ?? "",
        token,
      });
    } catch (err) {
      Alert.alert("无法打开文件", errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const showDiff = async (path: string) => {
    if (!threadId || !messageId) {
      void open(path);
      return;
    }
    setDiffState({ path, diff: null, loading: true });
    try {
      const result = await checkpoints.diff(agentId, threadId, messageId, path);
      setDiffState({ path, diff: result.diff, loading: false });
    } catch (err) {
      setDiffState(null);
      Alert.alert("无法读取差异", errorText(err));
    }
  };

  const applyRewind = async () => {
    if (!threadId || !messageId) {
      return;
    }
    setReverting(true);
    try {
      const result = await checkpoints.rewindApply(agentId, threadId, messageId);
      setLocallyReverted(true);
      Alert.alert(
        "已撤销",
        `已恢复 ${result.applied.length} 个文件${
          result.blocked.length ? `，${result.blocked.length} 个未恢复` : ""
        }`,
      );
      onReverted?.();
    } catch (err) {
      Alert.alert("撤销失败", errorText(err));
    } finally {
      setReverting(false);
    }
  };

  const undo = async () => {
    if (!threadId || !messageId || reverting) {
      return;
    }
    setReverting(true);
    try {
      const preview = await checkpoints.rewindPreview(
        agentId,
        threadId,
        messageId,
      );
      if (!preview.can_apply) {
        Alert.alert(
          "无法撤销",
          preview.unsafe.length > 0
            ? `有 ${preview.unsafe.length} 个文件无法安全恢复`
            : "本回合没有可恢复的文件",
        );
        return;
      }
      const count = preview.safe.length;
      Alert.alert(
        "撤销本回合修改",
        `将恢复 ${count} 个文件到修改前的内容，确定？`,
        [
          { text: "取消", style: "cancel" },
          {
            text: "撤销",
            style: "destructive",
            onPress: () => void applyRewind(),
          },
        ],
      );
    } catch (err) {
      Alert.alert("撤销失败", errorText(err));
    } finally {
      setReverting(false);
    }
  };

  const diffLines = (diffState?.diff ?? "").split("\n");

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Pressable
          style={styles.headerMain}
          onPress={() => setExpanded((value) => !value)}
          accessibilityLabel={expanded ? "收起修改的文件" : "展开修改的文件"}
        >
          <Ionicons name="create-outline" size={14} color={color.teal} />
          <Text style={styles.title}>修改的文件 · {paths.length}</Text>
          {summary ? (
            <Text style={styles.stats}>
              +{summary.additions} −{summary.deletions}
            </Text>
          ) : null}
          {reverted ? <Text style={styles.reverted}>已撤销</Text> : null}
          <Ionicons
            name={expanded ? "chevron-up" : "chevron-down"}
            size={14}
            color={color.faint}
          />
        </Pressable>
        {summary && !reverted ? (
          <Pressable
            style={styles.undo}
            onPress={() => void undo()}
            disabled={reverting}
            accessibilityLabel="撤销本回合修改"
          >
            {reverting ? (
              <ActivityIndicator size="small" color={color.danger} />
            ) : (
              <Text style={styles.undoText}>撤销</Text>
            )}
          </Pressable>
        ) : null}
      </View>
      {expanded
        ? paths.map((path) => {
            const name = basename(path);
            const fileStats = stats.get(path);
            return (
              <Pressable
                key={path}
                style={styles.row}
                onPress={() =>
                  threadId && messageId ? void showDiff(path) : void open(path)
                }
                disabled={busy !== null}
                accessibilityLabel={`查看文件 ${name}`}
              >
                <Ionicons
                  name={iconFor(fileType(name))}
                  size={16}
                  color={color.teal}
                />
                <View style={styles.body}>
                  <Text style={styles.name} numberOfLines={1}>
                    {name}
                  </Text>
                  <Text style={styles.path} numberOfLines={1}>
                    {path}
                  </Text>
                </View>
                {fileStats ? (
                  <Text style={styles.fileStats}>
                    +{fileStats.added} −{fileStats.removed}
                  </Text>
                ) : null}
                {busy === path ? (
                  <ActivityIndicator size="small" color={color.teal} />
                ) : (
                  <Ionicons
                    name={
                      threadId && messageId
                        ? "git-compare-outline"
                        : "download-outline"
                    }
                    size={15}
                    color={color.faint}
                  />
                )}
              </Pressable>
            );
          })
        : null}

      <Modal
        visible={diffState !== null}
        animationType="slide"
        onRequestClose={() => setDiffState(null)}
      >
        <SafeAreaView style={styles.modalRoot} edges={["top", "bottom"]}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle} numberOfLines={1}>
              {diffState?.path ?? ""}
            </Text>
            <Pressable
              style={styles.modalAction}
              onPress={() => {
                const path = diffState?.path;
                if (path) {
                  void open(path);
                }
              }}
              accessibilityLabel="打开文件"
            >
              <Ionicons name="open-outline" size={18} color={color.teal} />
            </Pressable>
            <Pressable
              style={styles.modalAction}
              onPress={() => setDiffState(null)}
              accessibilityLabel="关闭差异"
            >
              <Ionicons name="close" size={20} color={color.ink} />
            </Pressable>
          </View>
          {diffState?.loading ? (
            <View style={styles.diffLoading}>
              <ActivityIndicator color={color.teal} />
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.diffBody}>
              {diffLines.slice(0, MAX_DIFF_LINES).map((line, index) => {
                const added =
                  line.startsWith("+") && !line.startsWith("+++");
                const removed =
                  line.startsWith("-") && !line.startsWith("---");
                const hunk = line.startsWith("@@");
                return (
                  <Text
                    key={`${index}-${line.slice(0, 12)}`}
                    style={[
                      styles.diffLine,
                      added ? styles.diffAdd : null,
                      removed ? styles.diffDel : null,
                      hunk ? styles.diffHunk : null,
                    ]}
                  >
                    {line || " "}
                  </Text>
                );
              })}
              {diffLines.length > MAX_DIFF_LINES ? (
                <Text style={styles.diffTruncated}>
                  diff 过长，仅显示前 {MAX_DIFF_LINES} 行
                </Text>
              ) : null}
            </ScrollView>
          )}
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: "100%",
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  headerMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 2,
  },
  title: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "600",
    color: color.inkSecondary,
  },
  stats: { fontSize: 11, color: color.success },
  reverted: { fontSize: 10, color: color.muted },
  undo: { paddingHorizontal: 8, paddingVertical: 4 },
  undoText: { fontSize: 11, color: color.danger },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  body: { flex: 1, minWidth: 0 },
  name: { fontSize: 12, color: color.ink },
  path: { marginTop: 1, fontSize: 10, color: color.muted },
  fileStats: { fontSize: 10, color: color.muted },
  modalRoot: { flex: 1, backgroundColor: color.canvas },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  modalTitle: { flex: 1, fontSize: 14, fontWeight: "600", color: color.ink },
  modalAction: { padding: 4 },
  diffLoading: { flex: 1, alignItems: "center", justifyContent: "center" },
  diffBody: { padding: 12 },
  diffLine: {
    fontFamily: "monospace",
    fontSize: 11,
    lineHeight: 16,
    color: color.inkSecondary,
  },
  diffAdd: { color: color.success, backgroundColor: "#EAF7EC" },
  diffDel: { color: color.danger, backgroundColor: "#FDEEEC" },
  diffHunk: { color: color.teal },
  diffTruncated: {
    marginTop: 10,
    fontSize: 11,
    color: color.muted,
    textAlign: "center",
  },
});
