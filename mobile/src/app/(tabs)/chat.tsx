import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  SectionList,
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
import { ThreadsApi } from "../../core/api/threads";
import type { AgentSummary, ThreadSummary } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";
import { isAppChannelThread } from "../../utils/thread-channel";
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
        const agents = await new AgentsApi(httpClient).list("mine");
        const groups = await Promise.all(
          agents.map(async (agent: AgentSummary) => {
            try {
              const threads = await new ThreadsApi(httpClient).list(
                agent.agent_id,
                20,
              );
              return threads
                .filter(isAppChannelThread)
                .map((thread) => ({
                  agentId: agent.agent_id,
                  agentName: agent.name,
                  agent,
                  thread,
                }));
            } catch {
              return [] as ThreadRow[];
            }
          }),
        );
        const flat = groups
          .flat()
          .sort((a, b) =>
            String(b.thread.last_active ?? b.thread.created_at ?? "").localeCompare(
              String(a.thread.last_active ?? a.thread.created_at ?? ""),
            ),
          );
        console.log("[chat-list] threads", flat.length);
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
      void load(true);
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
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
          <Pressable style={styles.retry} onPress={() => void load(true)}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <SectionList<ThreadRow, ChatSection>
          sections={sections}
          keyExtractor={(item) => `${item.agentId}:${item.thread.thread_id}`}
          contentContainerStyle={styles.list}
          stickySectionHeadersEnabled={false}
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
          renderSectionHeader={({ section }) => (
            <View style={styles.sectionHeader}>
              <View style={styles.sectionBar} />
              <Text style={styles.sectionName} numberOfLines={1}>
                {section.agentName}
              </Text>
              <Text style={styles.sectionCount}>{section.data.length} 段</Text>
              <Pressable
                style={styles.sectionAdd}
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
          )}
          ListEmptyComponent={
            <View style={styles.center}>
              <Ionicons name="chatbubbles-outline" size={34} color={color.faint} />
              <Text style={styles.emptyTitle}>还没有对话</Text>
              <Text style={styles.emptyCopy}>从专家名册选一位，开始第一段对话。</Text>
              <Pressable
                style={styles.primary}
                onPress={() => router.navigate("/(tabs)/experts")}
              >
                <Text style={styles.primaryText}>选择专家</Text>
              </Pressable>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              style={styles.row}
              onPress={() => openThread(item)}
              onLongPress={() =>
                setActionTarget({
                  agentId: item.agentId,
                  threadId: item.thread.thread_id,
                  title: item.thread.title,
                })
              }
              delayLongPress={350}
            >
              <AgentAvatar agent={item.agent} size={40} cornerRadius={10} />
              <View style={styles.rowBody}>
                <View style={styles.rowTop}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {item.thread.title || "未命名对话"}
                  </Text>
                  {item.thread.turn_active ? (
                    <Text style={styles.live}>进行中</Text>
                  ) : null}
                  {item.thread.unread_count > 0 ? (
                    <View style={styles.unread}>
                      <Text style={styles.unreadText}>
                        {item.thread.unread_count}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {threadTime(item.thread.last_active ?? item.thread.created_at) ||
                    "刚刚"}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={color.faint} />
            </Pressable>
          )}
        />
      )}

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
  list: { paddingHorizontal: 16, paddingBottom: 32 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 4,
    paddingTop: 14,
    paddingBottom: 8,
  },
  sectionBar: {
    width: 3,
    height: 12,
    borderRadius: 2,
    backgroundColor: color.teal,
  },
  sectionName: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: color.textSecondary,
  },
  sectionCount: { fontSize: 11, color: color.faint },
  sectionAdd: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: color.tealSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: color.surface,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 14,
    marginBottom: 10,
  },
  rowBody: { flex: 1, marginLeft: 12, minWidth: 0 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowTitle: { flexShrink: 1, fontSize: 15, fontWeight: "600", color: color.ink },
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
  rowMeta: { marginTop: 4, fontSize: 12, color: color.muted },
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
  emptyTitle: { fontSize: 18, fontWeight: "600", color: color.ink },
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
