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
import { AgentsApi } from "../../core/api/agents";
import type { AgentSummary } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";

/** Admin picks which expert's workspace shell to open. */
export default function TerminalAgentPicker() {
  const { ready, user, httpClient } = useAuth();
  const router = useRouter();
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAdmin = user?.role === "admin";

  const load = useCallback(
    async (showSpinner: boolean) => {
      if (!isAdmin) return;
      if (showSpinner) setLoading(true);
      setError(null);
      try {
        const rows = await new AgentsApi(httpClient).list("mine");
        // Terminal is limited to experts the admin created (not shared ones).
        setAgents(rows.filter((agent) => agent.is_owner));
      } catch (err) {
        setError(loginErrorMessage(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [httpClient, isAdmin],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const openTerminal = (agent: AgentSummary) => {
    router.push({
      pathname: "/terminal/[agentId]",
      params: { agentId: agent.agent_id, name: agent.name },
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable
          onPress={() => router.back()}
          style={styles.back}
          hitSlop={12}
          accessibilityLabel="返回"
        >
          <Ionicons name="chevron-back" size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.title}>终端</Text>
        <View style={styles.countWrap}>
          <Text style={styles.count}>{agents.length} 位专家</Text>
        </View>
      </View>

      {!isAdmin ? (
        <View style={styles.center}>
          <Ionicons name="lock-closed-outline" size={30} color={color.faint} />
          <Text style={styles.muted}>仅管理员可以访问终端</Text>
        </View>
      ) : loading ? (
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
              <Ionicons name="terminal-outline" size={34} color={color.faint} />
              <Text style={styles.muted}>暂无你创建的专家</Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable style={styles.row} onPress={() => openTerminal(item)}>
              <AgentAvatar agent={item} size={44} cornerRadius={10} />
              <View style={styles.rowBody}>
                <Text style={styles.name} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={styles.meta} numberOfLines={1}>
                  {item.agent_id}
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
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  back: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: color.ink },
  countWrap: { paddingRight: 8 },
  count: { fontSize: 12, color: color.muted },
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    marginBottom: 8,
    backgroundColor: color.surface,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  rowBody: { flex: 1 },
  name: { fontSize: 15, fontWeight: "500", color: color.ink },
  meta: { marginTop: 2, fontSize: 11, color: color.muted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  muted: { fontSize: 13, color: color.muted },
  error: { fontSize: 13, color: color.danger, paddingHorizontal: 24, textAlign: "center" },
  retry: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.tealSoft,
  },
  retryText: { color: color.teal, fontSize: 13, fontWeight: "600" },
});
