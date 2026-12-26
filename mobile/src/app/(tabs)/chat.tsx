import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useFocusEffect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentAvatar } from "../../components/AgentAvatar";
import {
  ThreadActions,
  type ThreadActionTarget,
  type ThreadChange,
} from "../../components/ThreadActions";
import { AgentsApi } from "../../core/api/agents";
import type { AgentSummary, ThreadSummary } from "../../core/api/types";
import {
  CHAT_THREAD_LIMIT,
  loadAppThreads,
} from "../../core/thread-aggregate";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";
import { threadTime } from "../../utils/thread-time";

interface ThreadRow {
  agentId: string;
  agentName: string;
  agent: AgentSummary;
  thread: ThreadSummary;
}

interface ChatSection {
  agentId: string;
  agentName: string;
  agent: AgentSummary;
  data: ThreadRow[];
}

export default function ChatHomeScreen() {
  const { user, httpClient } = useAuth();
  const router = useRouter();
  const [rows, setRows] = useState<ThreadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionTarget, setActionTarget] = useState<ThreadActionTarget | null>(
    null,
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerAgents, setPickerAgents] = useState<AgentSummary[] | null>(
    null,
  );
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const loadedRef = useRef(false);

  const load = useCallback(
    async (spinner: boolean) => {
      if (!user) {
        return;
      }
      if (spinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const flat = await loadAppThreads(httpClient, CHAT_THREAD_LIMIT);
        console.log("[chat-list] threads", flat.length);
        loadedRef.current = true;
        setRows(flat);
      } catch (err) {
        console.log("[chat-list] failed", err);
        setError(loginErrorMessage(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [httpClient, user],
  );

  useFocusEffect(
    useCallback(() => {
      // Returning from a conversation refreshes silently; only the first
      // visit (or a failed first load) shows the full-screen spinner.
      void load(!loadedRef.current);
    }, [load]),
  );

  const openThread = (row: ThreadRow) => {
    router.push({
      pathname: "/chat/[agentId]",
      params: {
        agentId: row.agentId,
        name: row.agentName,
        title: row.thread.title ?? "",
        threadId: row.thread.thread_id,
      },
    });
  };

  /** Header "+": pick an expert, then start a fresh conversation with it. */
  const openPicker = () => {
    setPickerOpen(true);
    setPickerError(null);
    if (!pickerAgents) {
      setPickerLoading(true);
    }
    void new AgentsApi(httpClient)
      .list("mine")
      .then((rows) => setPickerAgents(rows))
      .catch((err) => setPickerError(loginErrorMessage(err)))
      .finally(() => setPickerLoading(false));
  };

  const startChat = (agent: AgentSummary) => {
    setPickerOpen(false);
    router.push({
      pathname: "/chat/[agentId]",
      params: { agentId: agent.agent_id, name: agent.name },
    });
  };

  const applyThreadChange = useCallback((change: ThreadChange) => {
    setRows((prev) =>
      change.type === "delete"
        ? prev.filter(
            (row) =>
              !(
                row.agentId === change.agentId &&
                row.thread.thread_id === change.threadId
              ),
          )
        : prev.map((row) =>
            row.agentId === change.agentId &&
            row.thread.thread_id === change.threadId
              ? { ...row, thread: { ...row.thread, title: change.title } }
              : row,
          ),
    );
  }, []);

  // `rows` is already sorted by last activity desc, so the first thread seen
  // for an expert fixes that expert's group position; Map keeps that order.
  const sections = useMemo(() => {
    const groups = new Map<string, ChatSection>();
    for (const row of rows) {
      const group = groups.get(row.agentId);
      if (group) {
        group.data.push(row);
      } else {
        groups.set(row.agentId, {
          agentId: row.agentId,
          agentName: row.agentName,
          agent: row.agent,
          data: [row],
        });
      }
    }
    return [...groups.values()];
  }, [rows]);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>对话</Text>
        <View style={styles.headerAction}>
          <Pressable
            onPress={openPicker}
            hitSlop={8}
            style={styles.addButton}
            accessibilityRole="button"
            accessibilityLabel="发起新对话"
          >
            <Ionicons name="add" size={20} color={color.teal} />
          </Pressable>
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error && sections.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
          <Pressable style={styles.retry} onPress={() => void load(true)}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <>
          {error ? <Text style={styles.banner}>{error}</Text> : null}
          <FlatList<ChatSection>
            data={sections}
            keyExtractor={(section) => section.agentId}
            contentContainerStyle={styles.list}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                tintColor={color.teal}
                colors={[color.teal]}
                onRefresh={() => {
                  setRefreshing(true);
                  void load(false);
                }}
              />
            }
            ListEmptyComponent={
              <View style={styles.empty}>
                <Ionicons
                  name="chatbubbles-outline"
                  size={34}
                  color={color.faint}
                />
                <Text style={styles.emptyTitle}>还没有对话</Text>
                <Text style={styles.emptyCopy}>
                  从专家名册选一位开始对话。还没有专家？请联系管理员分配，或在
                  Web 端创建。
                </Text>
                <Pressable
                  style={styles.primary}
                  onPress={() => router.push("/experts")}
                >
                  <Text style={styles.primaryText}>选择专家</Text>
                </Pressable>
              </View>
            }
            renderItem={({ item: section }) => (
              <View style={styles.group}>
                <View style={styles.groupHeader}>
                  <AgentAvatar
                    agent={section.agent}
                    size={30}
                    cornerRadius={8}
                  />
                  <Text style={styles.groupName} numberOfLines={1}>
                    {section.agentName}
                  </Text>
                  <Text style={styles.groupCount}>
                    {section.data.length} 个对话
                  </Text>
                  <Pressable
                    style={styles.groupAdd}
                    hitSlop={8}
                    accessibilityLabel={`为 ${section.agentName} 开始新对话`}
                    onPress={() =>
                      router.push({
                        pathname: "/chat/[agentId]",
                        params: {
                          agentId: section.agentId,
                          name: section.agentName,
                        },
                      })
                    }
                  >
                    <Ionicons name="add" size={16} color={color.teal} />
                  </Pressable>
                </View>
                {section.data.map((item, index) => (
                  <Pressable
                    key={item.thread.thread_id}
                    style={[
                      styles.threadRow,
                      index === section.data.length - 1
                        ? styles.threadRowLast
                        : null,
                    ]}
                    onPress={() => openThread(item)}
                    onLongPress={() =>
                      setActionTarget({
                        agentId: item.agentId,
                        threadId: item.thread.thread_id,
                        title: item.thread.title,
                      })
                    }
                    delayLongPress={350}
                    accessibilityLabel={`打开对话 ${
                      item.thread.title || "未命名对话"
                    }`}
                  >
                    <Text
                      style={[
                        styles.threadTitle,
                        item.thread.title ? null : styles.untitled,
                      ]}
                      numberOfLines={1}
                    >
                      {item.thread.title || "未命名对话"}
                    </Text>
                    <View style={styles.threadMeta}>
                      {item.thread.turn_active ? (
                        <Text style={styles.live}>进行中</Text>
                      ) : null}
                      <Text style={styles.threadTime}>
                        {threadTime(
                          item.thread.last_active ?? item.thread.created_at,
                        ) || "刚刚"}
                      </Text>
                      {item.thread.unread_count > 0 ? (
                        <View style={styles.unread}>
                          <Text style={styles.unreadText}>
                            {item.thread.unread_count}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </Pressable>
                ))}
              </View>
            )}
          />
        </>
      )}

      <Modal
        visible={pickerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPickerOpen(false)}
      >
        <Pressable
          style={styles.pickerBackdrop}
          onPress={() => setPickerOpen(false)}
          accessibilityLabel="关闭专家选择"
        >
          <Pressable style={styles.pickerSheet} onPress={() => undefined}>
            <View style={styles.pickerHeader}>
              <Text style={styles.pickerTitle}>选择专家</Text>
              <Pressable
                onPress={() => setPickerOpen(false)}
                hitSlop={8}
                accessibilityLabel="关闭"
              >
                <Ionicons name="close" size={20} color={color.muted} />
              </Pressable>
            </View>
            {pickerLoading && !pickerAgents ? (
              <View style={styles.pickerCenter}>
                <ActivityIndicator color={color.teal} />
              </View>
            ) : pickerError && !pickerAgents ? (
              <View style={styles.pickerCenter}>
                <Text style={styles.pickerError}>{pickerError}</Text>
                <Pressable style={styles.retry} onPress={openPicker}>
                  <Text style={styles.retryText}>重试</Text>
                </Pressable>
              </View>
            ) : (pickerAgents ?? []).length === 0 ? (
              <View style={styles.pickerCenter}>
                <Ionicons
                  name="people-outline"
                  size={30}
                  color={color.faint}
                />
                <Text style={styles.pickerEmptyTitle}>还没有可用专家</Text>
                <Text style={styles.pickerEmptyCopy}>
                  请联系管理员分配，或在 Web 端创建专家后再回来。
                </Text>
              </View>
            ) : (
              <ScrollView
                style={styles.pickerList}
                contentContainerStyle={styles.pickerListContent}
              >
                {(pickerAgents ?? []).map((agent) => (
                  <Pressable
                    key={agent.agent_id}
                    style={styles.pickerRow}
                    onPress={() => startChat(agent)}
                    accessibilityLabel={`与 ${agent.name} 开始新对话`}
                  >
                    <AgentAvatar agent={agent} size={38} cornerRadius={10} />
                    <View style={styles.pickerBody}>
                      <Text style={styles.pickerName} numberOfLines={1}>
                        {agent.name}
                        {agent.is_shared ? " · 共享" : ""}
                      </Text>
                      <Text style={styles.pickerMeta} numberOfLines={1}>
                        {agent.description || "开始新对话"}
                      </Text>
                    </View>
                    <Ionicons
                      name="chevron-forward"
                      size={16}
                      color={color.faint}
                    />
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      <ThreadActions
        target={actionTarget}
        httpClient={httpClient}
        onClose={() => setActionTarget(null)}
        onChanged={applyThreadChange}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  header: {
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  title: { fontSize: 17, fontWeight: "600", color: color.ink },
  headerAction: {
    position: "absolute",
    right: 14,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  addButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: color.tealSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  pickerBackdrop: {
    flex: 1,
    backgroundColor: "rgba(20,20,18,0.35)",
    justifyContent: "flex-end",
  },
  pickerSheet: {
    maxHeight: "70%",
    backgroundColor: color.surface,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    paddingBottom: 24,
  },
  pickerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  pickerTitle: { fontSize: 16, fontWeight: "600", color: color.ink },
  pickerCenter: {
    paddingVertical: 40,
    paddingHorizontal: 24,
    alignItems: "center",
  },
  pickerError: { color: color.danger, textAlign: "center" },
  pickerEmptyTitle: {
    marginTop: 10,
    fontSize: 15,
    fontWeight: "600",
    color: color.ink,
  },
  pickerEmptyCopy: {
    marginTop: 6,
    fontSize: 12.5,
    color: color.muted,
    textAlign: "center",
    lineHeight: 18,
  },
  pickerList: { maxHeight: 420 },
  pickerListContent: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 8 },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 8,
    paddingVertical: 9,
    borderRadius: radius.control,
  },
  pickerBody: { flex: 1, minWidth: 0 },
  pickerName: { fontSize: 15, fontWeight: "500", color: color.ink },
  pickerMeta: { marginTop: 2, fontSize: 11.5, color: color.muted },
  list: { paddingHorizontal: 16, paddingBottom: 32 },
  group: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    marginBottom: 12,
    overflow: "hidden",
  },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  groupName: { flex: 1, fontSize: 14, fontWeight: "600", color: color.ink },
  groupCount: { fontSize: 11, color: color.faint },
  groupAdd: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: color.tealSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  threadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  threadRowLast: { borderBottomWidth: 0 },
  threadTitle: { flex: 1, fontSize: 15, fontWeight: "500", color: color.ink },
  untitled: { color: color.muted, fontWeight: "400" },
  threadMeta: { flexDirection: "row", alignItems: "center", gap: 6 },
  threadTime: { fontSize: 11, color: color.faint },
  live: {
    fontSize: 10,
    color: color.teal,
    backgroundColor: color.tealSoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
  },
  unread: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: color.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadText: { color: color.white, fontSize: 10, fontWeight: "600" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  error: { color: color.danger, textAlign: "center" },
  retry: {
    marginTop: 12,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  retryText: { color: color.white },
  banner: {
    marginHorizontal: 16,
    marginTop: 4,
    marginBottom: 8,
    padding: 10,
    borderRadius: radius.control,
    backgroundColor: color.dangerSoft,
    color: color.danger,
    fontSize: 13,
  },
  empty: { paddingTop: 54, alignItems: "center", paddingHorizontal: 24 },
  emptyTitle: {
    marginTop: 12,
    fontSize: 16,
    fontWeight: "600",
    color: color.ink,
  },
  emptyCopy: {
    marginTop: 8,
    fontSize: 13,
    color: color.muted,
    textAlign: "center",
    lineHeight: 20,
  },
  primary: {
    marginTop: 18,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  primaryText: { color: color.white, fontSize: 14, fontWeight: "600" },
});
