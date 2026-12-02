import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  Redirect,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  ThreadActions,
  type ThreadActionTarget,
  type ThreadChange,
} from "../../components/ThreadActions";
import { ThreadsApi } from "../../core/api/threads";
import type { ThreadSummary } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";
import { isAppChannelThread } from "../../utils/thread-channel";
import { threadTime } from "../../utils/thread-time";

export default function AgentThreadsScreen() {
  const { agentId, name } = useLocalSearchParams<{
    agentId: string;
    name?: string;
  }>();
  const { ready, user, httpClient } = useAuth();
  const router = useRouter();

  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionTarget, setActionTarget] = useState<ThreadActionTarget | null>(
    null,
  );
  const loadedRef = useRef(false);

  const load = useCallback(
    async (spinner: boolean) => {
      if (!agentId || !user) {
        return;
      }
      if (spinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const rows = await new ThreadsApi(httpClient).list(agentId, 50);
        const appRows = rows.filter(isAppChannelThread);
        console.log("[expert-history] threads", appRows.length);
        loadedRef.current = true;
        setThreads(appRows);
      } catch (err) {
        console.log("[expert-history] failed", err);
        setError(loginErrorMessage(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [agentId, httpClient, user],
  );

  useFocusEffect(
    useCallback(() => {
      // Returning from a conversation refreshes silently; only the first
      // visit (or a failed first load) shows the full-screen spinner.
      void load(!loadedRef.current);
    }, [load]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/experts");
    }
  };

  const startNew = () => {
    router.push({
      pathname: "/chat/[agentId]",
      params: { agentId, name },
    });
  };

  const openThread = (thread: ThreadSummary) => {
    router.push({
      pathname: "/chat/[agentId]",
      params: {
        agentId,
        name,
        title: thread.title ?? "",
        threadId: thread.thread_id,
      },
    });
  };

  const applyThreadChange = useCallback((change: ThreadChange) => {
    setThreads((prev) =>
      change.type === "delete"
        ? prev.filter((thread) => thread.thread_id !== change.threadId)
        : prev.map((thread) =>
            thread.thread_id === change.threadId
              ? { ...thread, title: change.title }
              : thread,
          ),
    );
  }, []);

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Pressable
          onPress={goBack}
          hitSlop={12}
          style={styles.backButton}
          accessibilityLabel="返回"
        >
          <Ionicons name="chevron-back" size={26} color={color.ink} />
        </Pressable>
        <View style={styles.headerBody}>
          <Text style={styles.title} numberOfLines={1}>
            {name || "专家"}
          </Text>
          <Text style={styles.subtitle}>对话历史</Text>
        </View>
        <Pressable
          style={styles.newButton}
          onPress={startNew}
          accessibilityLabel="开始新对话"
        >
          <Ionicons name="add" size={14} color={color.teal} />
          <Text style={styles.newButtonText}>新对话</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error && threads.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
          <Pressable style={styles.retry} onPress={() => void load(true)}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <>
          {error ? <Text style={styles.banner}>{error}</Text> : null}
          <FlatList
            data={threads}
            keyExtractor={(thread) => thread.thread_id}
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
                  name="chatbubble-ellipses-outline"
                  size={34}
                  color={color.faint}
                />
                <Text style={styles.emptyTitle}>还没有对话</Text>
                <Text style={styles.emptyCopy}>
                  和这位专家的历史会话会出现在这里。
                </Text>
                <Pressable style={styles.primary} onPress={startNew}>
                  <Text style={styles.primaryText}>开始新对话</Text>
                </Pressable>
              </View>
            }
            renderItem={({ item, index }) => (
              <Pressable
                style={[
                  styles.row,
                  index === 0 ? styles.rowFirst : null,
                  index === threads.length - 1 ? styles.rowLast : null,
                ]}
                onPress={() => openThread(item)}
                onLongPress={() =>
                  setActionTarget({
                    agentId,
                    threadId: item.thread_id,
                    title: item.title,
                  })
                }
                delayLongPress={350}
                accessibilityLabel={`打开对话 ${
                  item.title || "未命名对话"
                }`}
              >
                <Text
                  style={[
                    styles.rowTitle,
                    item.title ? null : styles.untitled,
                  ]}
                  numberOfLines={1}
                >
                  {item.title || "未命名对话"}
                </Text>
                <View style={styles.rowMeta}>
                  {item.turn_active ? (
                    <Text style={styles.live}>进行中</Text>
                  ) : null}
                  <Text style={styles.rowTime}>
                    {threadTime(item.last_active ?? item.created_at) || "刚刚"}
                  </Text>
                  {item.unread_count > 0 ? (
                    <View style={styles.unread}>
                      <Text style={styles.unreadText}>{item.unread_count}</Text>
                    </View>
                  ) : null}
                </View>
              </Pressable>
            )}
          />
        </>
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
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerBody: { flex: 1, marginLeft: 2, minWidth: 0 },
  title: { fontSize: 17, fontWeight: "600", color: color.ink },
  subtitle: { marginTop: 2, fontSize: 11, color: color.muted },
  newButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.chip,
    backgroundColor: color.tealSoft,
  },
  newButtonText: { fontSize: 12, color: color.teal, fontWeight: "600" },
  list: { padding: 16, paddingBottom: 32 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: color.surface,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  rowFirst: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.row,
    borderTopRightRadius: radius.row,
  },
  rowLast: {
    borderBottomLeftRadius: radius.row,
    borderBottomRightRadius: radius.row,
  },
  rowTitle: { flex: 1, fontSize: 15, fontWeight: "500", color: color.ink },
  untitled: { color: color.muted, fontWeight: "400" },
  rowMeta: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowTime: { fontSize: 11, color: color.faint },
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
