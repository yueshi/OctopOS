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

import { ScreenHeader } from "../../components/ScreenHeader";
import { KnowledgeApi } from "../../core/api/knowledge";
import type { KnowledgeBase } from "../../core/api/types";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { color, radius } from "../../theme";

/** Read-only knowledge bases visible to the signed-in user. */
export default function KnowledgeScreen() {
  const { ready, user, httpClient } = useAuth();
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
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
        const rows = await new KnowledgeApi(httpClient).bases();
        loadedRef.current = true;
        setBases(rows);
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
      <ScreenHeader title="资料库" />
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error && bases.length === 0 ? (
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
          {error ? <Text style={styles.banner}>{error}</Text> : null}
          {bases.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="library-outline" size={34} color={color.faint} />
              <Text style={styles.emptyTitle}>还没有资料库</Text>
              <Text style={styles.emptyCopy}>
                在 Web 端创建资料库并上传文档后，会显示在这里。
              </Text>
            </View>
          ) : (
            bases.map((base) => (
              <View key={base.knowledge_base_id} style={styles.row}>
                <View style={styles.rowIcon}>
                  <Ionicons
                    name="library-outline"
                    size={18}
                    color={color.teal}
                  />
                </View>
                <View style={styles.rowBody}>
                  <View style={styles.nameRow}>
                    <Text style={styles.rowName} numberOfLines={1}>
                      {base.name}
                    </Text>
                    <Text style={styles.tag}>
                      {base.shared ? "共享" : "私有"}
                    </Text>
                  </View>
                  {base.description ? (
                    <Text style={styles.rowDesc} numberOfLines={2}>
                      {base.description}
                    </Text>
                  ) : null}
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    {base.owner_username
                      ? `归属 ${base.owner_username}`
                      : "我的"}
                  </Text>
                </View>
              </View>
            ))
          )}
          <Text style={styles.hint}>只读浏览，管理资料库请到 Web 端。</Text>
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
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    backgroundColor: color.surface,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 12,
    marginBottom: 8,
  },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: color.tealWash,
    alignItems: "center",
    justifyContent: "center",
  },
  rowBody: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowName: { flexShrink: 1, fontSize: 15, fontWeight: "500", color: color.ink },
  tag: {
    fontSize: 9,
    color: color.muted,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
    overflow: "hidden",
  },
  rowDesc: { marginTop: 3, fontSize: 12, color: color.muted, lineHeight: 17 },
  rowMeta: { marginTop: 4, fontSize: 11, color: color.faint },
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
