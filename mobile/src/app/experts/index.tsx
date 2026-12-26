import { useCallback, useEffect, useState } from "react";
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
import { Redirect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentAvatar } from "../../components/AgentAvatar";
import { ScreenHeader } from "../../components/ScreenHeader";
import { AgentsApi } from "../../core/api/agents";
import type { AgentSummary } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";

export default function ExpertsScreen() {
  const { ready, user, httpClient } = useAuth();
  const router = useRouter();
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (showSpinner: boolean) => {
      if (!user) {
        return;
      }
      if (showSpinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const rows = await new AgentsApi(httpClient).list("mine");
        console.log("[experts] loaded", rows.length);
        setAgents(rows);
      } catch (err) {
        console.log("[experts] failed", err);
        setError(loginErrorMessage(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [httpClient, user],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const openAgent = (agent: AgentSummary) => {
    router.push({
      pathname: "/experts/[agentId]",
      params: { agentId: agent.agent_id, name: agent.name },
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScreenHeader title="专家" />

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
        <FlatList
          data={agents}
          keyExtractor={(item) => item.agent_id}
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
            <View style={styles.center}>
              <Ionicons name="people-outline" size={34} color={color.faint} />
              <Text style={styles.emptyTitle}>还没有可用专家</Text>
              <Text style={styles.emptyCopy}>
                请联系管理员为你分配专家，或先在 Web 端创建专家，然后回来刷新。
              </Text>
              <Pressable
                style={styles.retry}
                onPress={() => void load(true)}
                accessibilityLabel="刷新专家列表"
              >
                <Text style={styles.retryText}>刷新</Text>
              </Pressable>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable style={styles.row} onPress={() => openAgent(item)}>
              <AgentAvatar agent={item} size={44} cornerRadius={10} />
              <View style={styles.rowBody}>
                <Text style={styles.name} numberOfLines={1}>
                  {item.name}
                  {item.is_shared ? " · 共享" : ""}
                </Text>
                <Text style={styles.description} numberOfLines={2}>
                  {item.description || "查看对话历史"}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={color.faint} />
            </Pressable>
          )}
        />
      )}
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
    right: 20,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  count: { fontSize: 12, color: color.muted },
  list: { paddingHorizontal: 16, paddingBottom: 32 },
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
  rowBody: { flex: 1, marginLeft: 12 },
  name: { fontSize: 16, fontWeight: "600", color: color.ink },
  description: { marginTop: 4, fontSize: 13, color: color.muted, lineHeight: 18 },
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
  emptyTitle: {
    marginTop: 12,
    fontSize: 16,
    fontWeight: "600",
    color: color.ink,
  },
  emptyCopy: {
    marginTop: 6,
    fontSize: 12,
    color: color.muted,
    textAlign: "center",
    lineHeight: 18,
  },
});
