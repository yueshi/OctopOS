import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentAvatar } from "../../components/AgentAvatar";
import { ScreenHeader } from "../../components/ScreenHeader";
import { AgentsApi } from "../../core/api/agents";
import { SkillsApi } from "../../core/api/skills";
import type { AgentSummary, SkillSummary } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";

interface SkillGroup {
  agent: AgentSummary;
  skills: SkillSummary[];
}

const KIND_LABEL: Record<string, string> = {
  builtin: "内置",
  package: "技能包",
  workspace: "工作区",
};

/** Read-only skills of every expert the user can access, grouped by expert. */
export default function SkillsScreen() {
  const { ready, user, httpClient } = useAuth();
  const [groups, setGroups] = useState<SkillGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
        const agents = await new AgentsApi(httpClient).list("mine");
        const api = new SkillsApi(httpClient);
        let failed = 0;
        const next = await Promise.all(
          agents.map(async (agent: AgentSummary) => {
            try {
              const skills = await api.list(agent.agent_id);
              return skills.length > 0 ? { agent, skills } : null;
            } catch {
              failed += 1;
              return null;
            }
          }),
        );
        if (agents.length > 0 && failed === agents.length) {
          setError("无法读取技能列表，请确认服务端版本后重试");
        } else {
          setGroups(next.filter((group): group is SkillGroup => group !== null));
        }
        loadedRef.current = true;
      } catch (err) {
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
      void load(!loadedRef.current);
    }, [load]),
  );

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScreenHeader title="技能" />
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error && groups.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
          <Pressable style={styles.retry} onPress={() => void load(true)}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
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
        >
          {groups.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="sparkles-outline" size={34} color={color.faint} />
              <Text style={styles.emptyTitle}>没有可查看的技能</Text>
              <Text style={styles.emptyCopy}>
                专家安装技能后，会按专家分组显示在这里。
              </Text>
            </View>
          ) : (
            groups.map((group) => (
              <View key={group.agent.agent_id} style={styles.card}>
                <View style={styles.groupHeader}>
                  <AgentAvatar agent={group.agent} size={30} cornerRadius={8} />
                  <Text style={styles.groupName} numberOfLines={1}>
                    {group.agent.name}
                  </Text>
                  <Text style={styles.groupCount}>
                    {group.skills.length} 个技能
                  </Text>
                </View>
                {group.skills.map((skill, index) => (
                  <View
                    key={skill.slug}
                    style={[
                      styles.skillRow,
                      index === group.skills.length - 1 && styles.skillRowLast,
                    ]}
                  >
                    <View style={styles.skillBody}>
                      <View style={styles.nameRow}>
                        <Text style={styles.skillName} numberOfLines={1}>
                          {skill.name || skill.slug}
                        </Text>
                        {!skill.enabled ? (
                          <Text style={styles.disabled}>已停用</Text>
                        ) : null}
                      </View>
                      {skill.description ? (
                        <Text style={styles.skillDesc} numberOfLines={2}>
                          {skill.description}
                        </Text>
                      ) : null}
                      <Text style={styles.skillKind}>
                        {KIND_LABEL[skill.kind] ?? skill.kind}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            ))
          )}
          <Text style={styles.hint}>只读浏览，管理技能请到 Web 端。</Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  card: {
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
  skillRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  skillRowLast: { borderBottomWidth: 0 },
  skillBody: { minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  skillName: { flexShrink: 1, fontSize: 14, fontWeight: "500", color: color.ink },
  disabled: {
    fontSize: 9,
    color: color.muted,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
  },
  skillDesc: { marginTop: 3, fontSize: 12, color: color.muted, lineHeight: 17 },
  skillKind: { marginTop: 4, fontSize: 10, color: color.faint },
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
  error: { color: color.danger, textAlign: "center" },
  retry: {
    marginTop: 12,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  retryText: { color: color.white },
  hint: {
    marginTop: 4,
    marginHorizontal: 4,
    fontSize: 11,
    color: color.faint,
    textAlign: "center",
  },
});
