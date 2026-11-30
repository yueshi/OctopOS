import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { loginErrorMessage, useAuth } from "../../../features/auth";
import { AppIcon } from "../../../miniapp/AppIcon";
import { getApp } from "../../../miniapp/api";
import type { AppDetail } from "../../../miniapp/types";
import { color, radius } from "../../../theme";

const PERMISSION_LABEL: Record<string, string> = {
  view: "只读",
  edit_data: "可编辑数据",
  edit_structure: "可编辑结构",
};

export default function MiniAppDetailScreen() {
  const { appId, name } = useLocalSearchParams<{
    appId: string;
    name?: string;
  }>();
  const { ready, user, httpClient } = useAuth();
  const router = useRouter();

  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!appId) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const app = await getApp(httpClient, appId);
      setDetail(app);
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [appId, httpClient]);

  useEffect(() => {
    void load();
  }, [load]);

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/miniapp");
    }
  };

  const scopeKey = String(user?.id ?? "anon");
  const title = detail?.name || name || "MiniApp";

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Pressable onPress={goBack} hitSlop={12} style={styles.backButton}>
          <Ionicons name="chevron-back" size={26} color={color.ink} />
        </Pressable>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error || !detail ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error || "无法读取应用"}</Text>
          <Pressable style={styles.retry} onPress={() => void load()}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.hero}>
            <AppIcon
              key={`${scopeKey}:${detail.app_id}`}
              app={detail}
              httpClient={httpClient}
              scopeKey={scopeKey}
              size={72}
            />
            <Text style={styles.name}>{detail.name}</Text>
            <Text style={styles.description}>
              {detail.description || "暂无描述"}
            </Text>
          </View>

          <View style={styles.card}>
            <Row label="归属" value={ownerLabel(detail, user?.id)} />
            <Row
              label="我的权限"
              value={PERMISSION_LABEL[detail.permission] ?? detail.permission}
            />
            <Row label="数据行数" value={`${detail.row_count}`} />
            <Row label="专家" value={detail.agent_name || detail.agent_id} />
          </View>

          {(detail.tables ?? []).length > 0 ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>数据表</Text>
              {(detail.tables ?? []).map((table) => (
                <Row
                  key={table.table_key}
                  label={table.label || table.table_key}
                  value={`${table.row_count} 行`}
                />
              ))}
            </View>
          ) : null}

          {(detail.capabilities ?? []).length > 0 ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>页面能力</Text>
              <View style={styles.caps}>
                {(detail.capabilities ?? []).map((cap) => (
                  <Text key={cap} style={styles.cap}>
                    {cap}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.placeholder}>
            <Text style={styles.placeholderTitle}>WebView 宿主已接入</Text>
            <Text style={styles.placeholderCopy}>
              应用页面用 dashboard 同款双层沙箱打开；rows / append / asset / service /
              AI 任务等桥接可继续扩展。
            </Text>
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

function ownerLabel(app: AppDetail, userId: string | undefined): string {
  if (String(app.owner_user_id) === String(userId)) {
    return "我建的";
  }
  if (
    app.agent_owner_user_id !== null &&
    String(app.agent_owner_user_id) === String(userId)
  ) {
    return "我 Agent 上的";
  }
  return app.owner_username ? `共享自 ${app.owner_username}` : "共享";
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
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
  title: {
    flex: 1,
    marginLeft: 4,
    fontSize: 17,
    fontWeight: "600",
    color: color.ink,
  },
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
  content: { padding: 16, paddingBottom: 32 },
  hero: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 20,
    alignItems: "center",
  },
  name: { marginTop: 12, fontSize: 20, fontWeight: "700", color: color.ink },
  description: {
    marginTop: 6,
    fontSize: 13,
    color: color.muted,
    textAlign: "center",
    lineHeight: 19,
  },
  card: {
    marginTop: 12,
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  cardTitle: {
    paddingVertical: 6,
    fontSize: 13,
    color: color.muted,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    gap: 12,
  },
  rowLabel: { fontSize: 14, color: color.muted },
  rowValue: { fontSize: 14, color: color.ink, flexShrink: 1 },
  caps: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 6 },
  cap: {
    fontSize: 12,
    color: color.teal,
    backgroundColor: color.tealSoft,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  placeholder: {
    marginTop: 12,
    borderRadius: radius.card,
    backgroundColor: color.warningSoft,
    padding: 16,
  },
  placeholderTitle: { fontSize: 14, fontWeight: "600", color: color.warning },
  placeholderCopy: {
    marginTop: 6,
    fontSize: 13,
    color: color.warning,
    lineHeight: 19,
  },
});
