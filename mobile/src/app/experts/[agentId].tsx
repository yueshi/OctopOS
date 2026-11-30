import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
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

import { AgentAvatar } from "../../components/AgentAvatar";
import { AgentsApi } from "../../core/api/agents";
import { ThreadsApi } from "../../core/api/threads";
import type { AgentSummary, ThreadSummary } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";
import { isAppChannelThread } from "../../utils/thread-channel";

/**
 * WeChat contact-profile layout: big square avatar, contact lines, full-width
 * sections (no cards) and a centered 发消息 row. Deliberate exception to the
 * rounded-card system, per the reference screenshot.
 */
export default function ExpertProfileScreen() {
  const { agentId, name } = useLocalSearchParams<{
    agentId: string;
    name?: string;
  }>();
  const { ready, user, httpClient } = useAuth();
  const router = useRouter();

  const [agent, setAgent] = useState<AgentSummary | null>(null);
  const [threadCount, setThreadCount] = useState<number | null>(null);
  const [latestThreadId, setLatestThreadId] = useState<string | null>(null);
  const [latestTitle, setLatestTitle] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const loadedRef = useRef(false);

  const load = useCallback(
    async (showSpinner: boolean) => {
      if (!agentId || !user) {
        return;
      }
      if (showSpinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const [detail, threads] = await Promise.all([
          new AgentsApi(httpClient).get(agentId),
          new ThreadsApi(httpClient)
            .list(agentId, 50)
            .catch(() => [] as ThreadSummary[]),
        ]);
        const appThreads = threads.filter(isAppChannelThread);
        setAgent(detail);
        setThreadCount(appThreads.length);
        setLatestThreadId(appThreads[0]?.thread_id ?? null);
        setLatestTitle(appThreads[0]?.title ?? null);
        loadedRef.current = true;
      } catch (err) {
        setError(loginErrorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [agentId, httpClient, user],
  );

  useFocusEffect(
    useCallback(() => {
      void load(!loadedRef.current);
    }, [load]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/experts");
    }
  };

  const startChat = () => {
    if (!agentId) {
      return;
    }
    router.push({
      pathname: "/chat/[agentId]",
      params: {
        agentId,
        name: agent?.name ?? name,
        ...(latestThreadId
          ? { threadId: latestThreadId, title: latestTitle ?? "" }
          : {}),
      },
    });
  };

  const openHistory = () => {
    if (!agentId) {
      return;
    }
    router.push({
      pathname: "/threads/[agentId]",
      params: { agentId, name: agent?.name ?? name },
    });
  };

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  if (!agentId) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <Text style={styles.error}>缺少 agentId</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!agent) {
    return (
      <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
        <View style={styles.nav}>
          <Pressable
            onPress={goBack}
            hitSlop={12}
            style={styles.navButton}
            accessibilityLabel="返回"
          >
            <Ionicons name="chevron-back" size={26} color={color.ink} />
          </Pressable>
          <View style={styles.navSpacer} />
        </View>
        <View style={styles.center}>
          {loading ? (
            <ActivityIndicator color={color.teal} />
          ) : (
            <>
              <Text style={styles.error}>{error || "无法读取专家资料"}</Text>
              <Pressable style={styles.retry} onPress={() => void load(true)}>
                <Text style={styles.retryText}>重试</Text>
              </Pressable>
            </>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const owner = agent.is_shared
    ? `共享自 ${agent.owner_username ?? "其他用户"}`
    : "我的专家";

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.nav}>
        <Pressable
          onPress={goBack}
          hitSlop={12}
          style={styles.navButton}
          accessibilityLabel="返回"
        >
          <Ionicons name="chevron-back" size={26} color={color.ink} />
        </Pressable>
        <View style={styles.navSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.profile}>
          <AgentAvatar agent={agent} size={96} cornerRadius={18} />
          <View style={styles.profileBody}>
            <Text style={styles.name} numberOfLines={2}>
              {agent.name}
            </Text>
            <Text style={styles.agentId} numberOfLines={1} selectable>
              Agent ID：{agent.agent_id}
            </Text>
            <Text style={styles.bio} numberOfLines={3}>
              简介：{agent.description || "—"}
            </Text>
          </View>
        </View>

        <Pressable
          style={styles.section}
          onPress={() => setDetailsOpen((value) => !value)}
        >
          <View style={styles.sectionRow}>
            <Text style={styles.sectionTitle}>专家资料</Text>
            <Ionicons
              name={detailsOpen ? "chevron-down" : "chevron-forward"}
              size={18}
              color={color.faint}
            />
          </View>
          <Text style={styles.sectionCaption}>模型与归属信息</Text>
          {detailsOpen ? (
            <View style={styles.details}>
              <DetailRow label="归属" value={owner} />
              <DetailRow label="模型" value={agent.default_model || "默认模型"} />
              <DetailRow label="性格" value={agent.persona_mbti || "—"} />
              <DetailRow label="共享" value={agent.is_shared ? "是" : "否"} />
            </View>
          ) : null}
        </Pressable>

        <Pressable style={styles.section} onPress={openHistory}>
          <View style={styles.sectionRow}>
            <View style={styles.sectionBody}>
              <Text style={styles.sectionTitle}>对话历史</Text>
              <Text style={styles.sectionCaption}>
                {threadCount === null
                  ? "查看历史会话"
                  : `${threadCount} 段 App 内对话`}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={color.faint} />
          </View>
        </Pressable>

        <Pressable style={styles.action} onPress={startChat}>
          <Ionicons
            name="chatbubble-ellipses-outline"
            size={20}
            color={color.teal}
          />
          <Text style={styles.actionText}>发消息</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  nav: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    backgroundColor: color.surface,
  },
  navButton: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  navSpacer: { flex: 1 },
  content: { paddingBottom: 32 },
  profile: {
    flexDirection: "row",
    gap: 16,
    backgroundColor: color.surface,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 22,
  },
  profileBody: { flex: 1, minWidth: 0, paddingTop: 2 },
  name: { fontSize: 22, fontWeight: "700", color: color.ink, lineHeight: 28 },
  agentId: {
    marginTop: 4,
    fontSize: 12,
    color: color.textSecondary,
    letterSpacing: 0.2,
  },
  bio: { marginTop: 6, fontSize: 13, color: color.muted, lineHeight: 19 },
  section: {
    marginTop: 8,
    backgroundColor: color.surface,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  sectionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sectionBody: { flex: 1, minWidth: 0 },
  sectionTitle: { fontSize: 16, fontWeight: "600", color: color.ink },
  sectionCaption: { marginTop: 4, fontSize: 13, color: color.muted, lineHeight: 18 },
  details: {
    marginTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.lineSoft,
    paddingTop: 6,
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 6,
  },
  detailLabel: { fontSize: 13, color: color.muted },
  detailValue: {
    fontSize: 13,
    color: color.ink,
    flexShrink: 1,
    textAlign: "right",
  },
  action: {
    marginTop: 8,
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: color.surface,
  },
  actionText: { fontSize: 17, fontWeight: "500", color: color.ink },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  error: { color: color.danger, textAlign: "center" },
  retry: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  retryText: { color: color.white },
});
