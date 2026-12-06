import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useFocusEffect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentAvatar } from "../../components/AgentAvatar";
import { AgentsApi } from "../../core/api/agents";
import { CronApi } from "../../core/api/cron";
import type { AgentSummary, CronJob } from "../../core/api/types";
import { describeTrigger, formatLastRun } from "../../core/cron-display";
import {
  TASK_THREAD_LIMIT,
  loadAppThreads,
  type AppThreadRow,
} from "../../core/thread-aggregate";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";
import { threadTime } from "../../utils/thread-time";

type Segment = "active" | "automation";

interface CronGroup {
  agent: AgentSummary;
  jobs: CronJob[];
}

const STATUS_LABEL: Record<string, string> = {
  ok: "成功",
  error: "失败",
  running: "运行中",
};

/** Task center: in-progress/unread conversations + per-expert automations. */
export default function TasksScreen() {
  const { user, httpClient } = useAuth();
  const router = useRouter();

  const [segment, setSegment] = useState<Segment>("active");
  const [rows, setRows] = useState<AppThreadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<CronGroup[]>([]);
  const [autoLoading, setAutoLoading] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const autoLoadedRef = useRef(false);

  const loadActive = useCallback(
    async (spinner: boolean) => {
      if (!user) {
        return;
      }
      if (spinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const flat = await loadAppThreads(httpClient, TASK_THREAD_LIMIT);
        loadedRef.current = true;
        setRows(
          flat.filter(
            (row) => row.thread.turn_active || row.thread.unread_count > 0,
          ),
        );
      } catch (err) {
        setError(loginErrorMessage(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [httpClient, user],
  );

  const loadAutomation = useCallback(async () => {
    if (!user) {
      return;
    }
    setAutoLoading(true);
    setAutoError(null);
    try {
      const agents = await new AgentsApi(httpClient).list("mine");
      const api = new CronApi(httpClient);
      const next = await Promise.all(
        agents.map(async (agent: AgentSummary) => {
          try {
            const jobs = await api.list(agent.agent_id);
            return jobs.length > 0 ? { agent, jobs } : null;
          } catch {
            // A shared expert the caller cannot manage returns [] anyway; a
            // hard failure must not blank the page.
            return null;
          }
        }),
      );
      autoLoadedRef.current = true;
      setGroups(next.filter((group): group is CronGroup => group !== null));
    } catch (err) {
      setAutoError(loginErrorMessage(err));
    } finally {
      setAutoLoading(false);
      setRefreshing(false);
    }
  }, [httpClient, user]);

  useFocusEffect(
    useCallback(() => {
      void loadActive(!loadedRef.current);
    }, [loadActive]),
  );

  const changeSegment = (next: Segment) => {
    setSegment(next);
    if (next === "automation" && !autoLoadedRef.current && !autoLoading) {
      void loadAutomation();
    }
  };

  const refresh = () => {
    setRefreshing(true);
    if (segment === "active") {
      void loadActive(false);
    } else {
      void loadAutomation();
    }
  };

  const openThread = (row: AppThreadRow) => {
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

  const toggleJob = async (agentId: string, job: CronJob, enabled: boolean) => {
    setBusyKey(job.id);
    const apply = (value: boolean) =>
      setGroups((prev) =>
        prev.map((group) =>
          group.agent.agent_id === agentId
            ? {
                ...group,
                jobs: group.jobs.map((item) =>
                  item.id === job.id ? { ...item, enabled: value } : item,
                ),
              }
            : group,
        ),
      );
    apply(enabled);
    try {
      await new CronApi(httpClient).update(agentId, job.id, { enabled });
    } catch (err) {
      apply(!enabled);
      Alert.alert("操作失败", loginErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const runNow = async (agentId: string, job: CronJob) => {
    setBusyKey(job.id);
    try {
      await new CronApi(httpClient).runNow(agentId, job.id);
      Alert.alert("已触发", `${job.name || excerpt(job.prompt)} 已开始运行`);
    } catch (err) {
      Alert.alert("触发失败", loginErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>任务</Text>
      </View>

      <View style={styles.segments}>
        {(
          [
            { key: "active", label: "进行中" },
            { key: "automation", label: "自动化" },
          ] as const
        ).map((item) => {
          const active = segment === item.key;
          return (
            <Pressable
              key={item.key}
              onPress={() => changeSegment(item.key)}
              style={[styles.segment, active && styles.segmentActive]}
            >
              <Text
                style={[styles.segmentText, active && styles.segmentTextActive]}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {segment === "active" ? (
        loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={color.teal} />
          </View>
        ) : error && rows.length === 0 ? (
          <View style={styles.center}>
            <Text style={styles.error}>{error}</Text>
            <Pressable style={styles.retry} onPress={() => void loadActive(true)}>
              <Text style={styles.retryText}>重试</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={styles.list}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                tintColor={color.teal}
                colors={[color.teal]}
                onRefresh={refresh}
              />
            }
          >
            {error ? <Text style={styles.banner}>{error}</Text> : null}
            {rows.length === 0 ? (
              <View style={styles.empty}>
                <Ionicons
                  name="clipboard-outline"
                  size={34}
                  color={color.faint}
                />
                <Text style={styles.emptyTitle}>当前没有进行中的任务</Text>
                <Text style={styles.emptyCopy}>
                  有对话正在运行或收到新消息时，会出现在这里。
                </Text>
                <Pressable
                  style={styles.primary}
                  onPress={() => router.navigate("/(tabs)/chat")}
                >
                  <Text style={styles.primaryText}>去对话</Text>
                </Pressable>
              </View>
            ) : (
              rows.map((row) => (
                <Pressable
                  key={row.thread.thread_id}
                  style={styles.row}
                  onPress={() => openThread(row)}
                  accessibilityLabel={`打开对话 ${row.thread.title || "未命名对话"}`}
                >
                  <AgentAvatar agent={row.agent} size={40} cornerRadius={10} />
                  <View style={styles.rowBody}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {row.thread.title || "未命名对话"}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {row.agentName} ·{" "}
                      {row.thread.turn_active
                        ? "进行中"
                        : `${row.thread.unread_count} 未读`}{" "}
                      ·{" "}
                      {threadTime(
                        row.thread.last_active ?? row.thread.created_at,
                      ) || "刚刚"}
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={color.faint}
                  />
                </Pressable>
              ))
            )}
          </ScrollView>
        )
      ) : autoLoading && groups.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : autoError && groups.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.error}>{autoError}</Text>
          <Pressable style={styles.retry} onPress={() => void loadAutomation()}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={color.teal}
              colors={[color.teal]}
              onRefresh={refresh}
            />
          }
        >
          {autoError ? <Text style={styles.banner}>{autoError}</Text> : null}
          {groups.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="alarm-outline" size={34} color={color.faint} />
              <Text style={styles.emptyTitle}>还没有自动化任务</Text>
              <Text style={styles.emptyCopy}>
                在 Web 端「自动化」中创建定时任务；共享专家的任务由所有者管理。
              </Text>
            </View>
          ) : (
            groups.map((group) => (
              <View key={group.agent.agent_id} style={styles.group}>
                <View style={styles.groupHeader}>
                  <AgentAvatar agent={group.agent} size={30} cornerRadius={8} />
                  <Text style={styles.groupName} numberOfLines={1}>
                    {group.agent.name}
                  </Text>
                  <Text style={styles.groupCount}>
                    {group.jobs.length} 个任务
                  </Text>
                </View>
                {group.jobs.map((job, index) => {
                  const lastRun = formatLastRun(job.last_run_at);
                  const status = job.last_status
                    ? STATUS_LABEL[job.last_status] ?? job.last_status
                    : null;
                  const meta = [
                    describeTrigger(job.trigger),
                    lastRun ? `上次 ${lastRun}` : null,
                    status,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <View
                      key={job.id}
                      style={[
                        styles.jobRow,
                        index === group.jobs.length - 1 && styles.jobRowLast,
                      ]}
                    >
                      <View style={styles.jobBody}>
                        <Text style={styles.jobName} numberOfLines={1}>
                          {job.name || excerpt(job.prompt)}
                        </Text>
                        <Text style={styles.jobMeta} numberOfLines={2}>
                          {meta}
                        </Text>
                      </View>
                      <Switch
                        value={job.enabled}
                        disabled={busyKey !== null}
                        onValueChange={(value) =>
                          void toggleJob(group.agent.agent_id, job, value)
                        }
                        trackColor={{ true: color.teal, false: color.line }}
                        thumbColor={color.white}
                        ios_backgroundColor={color.line}
                      />
                      <Pressable
                        style={styles.runButton}
                        disabled={busyKey !== null}
                        onPress={() => void runNow(group.agent.agent_id, job)}
                        accessibilityLabel={`立即运行 ${job.name || ""}`}
                      >
                        {busyKey === job.id ? (
                          <ActivityIndicator size="small" color={color.teal} />
                        ) : (
                          <>
                            <Ionicons name="play" size={12} color={color.teal} />
                            <Text style={styles.runText}>运行</Text>
                          </>
                        )}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            ))
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function excerpt(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return "未命名任务";
  }
  return collapsed.length > 18 ? `${collapsed.slice(0, 18)}…` : collapsed;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  header: {
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 17, fontWeight: "600", color: color.ink },
  segments: {
    flexDirection: "row",
    marginHorizontal: 16,
    marginBottom: 12,
    backgroundColor: color.surfaceMuted,
    borderRadius: radius.control + 2,
    padding: 4,
  },
  segment: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: radius.control,
    alignItems: "center",
  },
  segmentActive: { backgroundColor: color.surface },
  segmentText: { fontSize: 14, color: color.muted },
  segmentTextActive: { color: color.ink, fontWeight: "600" },
  list: { paddingHorizontal: 16, paddingBottom: 32 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: color.surface,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 12,
    marginBottom: 8,
  },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, fontWeight: "500", color: color.ink },
  rowMeta: { marginTop: 4, fontSize: 11, color: color.faint },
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
  jobRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  jobRowLast: { borderBottomWidth: 0 },
  jobBody: { flex: 1, minWidth: 0 },
  jobName: { fontSize: 14, fontWeight: "500", color: color.ink },
  jobMeta: { marginTop: 3, fontSize: 11, color: color.muted, lineHeight: 15 },
  runButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    minWidth: 48,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: radius.chip,
    backgroundColor: color.tealSoft,
    justifyContent: "center",
  },
  runText: { fontSize: 11, color: color.teal, fontWeight: "600" },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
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
