import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThreadsApi } from "../core/api/threads";
import type { HttpClient } from "../core/api/http";
import { loginErrorMessage } from "../features/auth";
import { color, radius } from "../theme";

export interface ThreadActionTarget {
  agentId: string;
  threadId: string;
  title: string | null;
}

export type ThreadChange =
  | { type: "rename"; agentId: string; threadId: string; title: string }
  | { type: "delete"; agentId: string; threadId: string };

/**
 * Long-press actions for a conversation: rename / delete.
 * A custom modal is used instead of Alert.prompt (iOS-only) so Android can
 * rename too.
 */
export function ThreadActions({
  target,
  httpClient,
  onClose,
  onChanged,
}: {
  target: ThreadActionTarget | null;
  httpClient: HttpClient;
  onClose: () => void;
  onChanged: (change: ThreadChange) => void;
}) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<"menu" | "rename">("menu");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      return;
    }
    setStep("menu");
    setDraft(target.title?.trim() ?? "");
    setBusy(false);
    setError(null);
  }, [target]);

  if (!target) {
    return null;
  }

  const rename = async () => {
    const next = draft.trim();
    if (!next) {
      setError("标题不能为空");
      return;
    }
    if (next === (target.title?.trim() ?? "")) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await new ThreadsApi(httpClient).update(target.agentId, target.threadId, {
        title: next,
      });
      onChanged({
        type: "rename",
        agentId: target.agentId,
        threadId: target.threadId,
        title: next,
      });
      onClose();
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await new ThreadsApi(httpClient).remove(target.agentId, target.threadId);
      onChanged({
        type: "delete",
        agentId: target.agentId,
        threadId: target.threadId,
      });
      onClose();
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert("删除会话", "删除后无法恢复。", [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void doDelete() },
    ]);
  };

  return (
    <Modal
      transparent
      visible
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={onClose} />
        {step === "menu" ? (
          <View
            style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}
          >
            <Text style={styles.sheetTitle} numberOfLines={2}>
              {target.title?.trim() || "未命名对话"}
            </Text>
            <Pressable
              style={styles.sheetRow}
              onPress={() => setStep("rename")}
              disabled={busy}
            >
              <Ionicons
                name="pencil-outline"
                size={18}
                color={color.inkSecondary}
              />
              <Text style={styles.sheetRowText}>修改标题</Text>
            </Pressable>
            <Pressable
              style={styles.sheetRow}
              onPress={confirmDelete}
              disabled={busy}
            >
              <Ionicons name="trash-outline" size={18} color={color.danger} />
              <Text style={[styles.sheetRowText, styles.danger]}>删除会话</Text>
            </Pressable>
            {busy ? (
              <ActivityIndicator color={color.teal} style={styles.busy} />
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.divider} />
            <Pressable
              style={[styles.sheetRow, styles.cancelRow]}
              onPress={onClose}
              disabled={busy}
            >
              <Text style={[styles.sheetRowText, styles.cancelText]}>取消</Text>
            </Pressable>
          </View>
        ) : (
          <KeyboardAvoidingView
            style={styles.centerWrap}
            // Edge-to-edge Android no longer resizes for the IME.
            behavior="padding"
          >
            <View style={styles.card}>
              <Text style={styles.cardTitle}>修改标题</Text>
              <TextInput
                style={styles.input}
                value={draft}
                onChangeText={setDraft}
                placeholder="会话标题"
                placeholderTextColor={color.faint}
                maxLength={80}
                autoFocus
                editable={!busy}
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <View style={styles.actions}>
                <Pressable
                  style={[styles.button, styles.cancelButton]}
                  onPress={onClose}
                  disabled={busy}
                >
                  <Text style={styles.cancelButtonText}>取消</Text>
                </Pressable>
                <Pressable
                  style={[styles.button, styles.saveButton, busy && styles.disabled]}
                  onPress={() => void rename()}
                  disabled={busy}
                >
                  {busy ? (
                    <ActivityIndicator color={color.white} size="small" />
                  ) : (
                    <Text style={styles.saveButtonText}>保存</Text>
                  )}
                </Pressable>
              </View>
            </View>
          </KeyboardAvoidingView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.surface,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    paddingTop: 16,
    paddingHorizontal: 16,
  },
  sheetTitle: {
    marginBottom: 6,
    paddingHorizontal: 4,
    fontSize: 14,
    fontWeight: "600",
    color: color.ink,
  },
  sheetRow: {
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 4,
  },
  sheetRowText: { fontSize: 15, color: color.ink },
  danger: { color: color.danger },
  busy: { marginVertical: 8 },
  error: { marginTop: 8, fontSize: 12, color: color.danger },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.line,
    marginTop: 4,
  },
  cancelRow: { justifyContent: "center" },
  cancelText: { color: color.muted },
  centerWrap: { flex: 1, justifyContent: "center", padding: 24 },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    padding: 18,
  },
  cardTitle: { fontSize: 16, fontWeight: "600", color: color.ink },
  input: {
    marginTop: 12,
    height: 44,
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 12,
    fontSize: 15,
    color: color.ink,
  },
  actions: { flexDirection: "row", gap: 10, marginTop: 16 },
  button: {
    flex: 1,
    height: 42,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelButton: { backgroundColor: color.surfaceMuted },
  cancelButtonText: { fontSize: 15, color: color.textSecondary },
  saveButton: { backgroundColor: color.teal },
  saveButtonText: { fontSize: 15, fontWeight: "600", color: color.white },
  disabled: { opacity: 0.6 },
});
