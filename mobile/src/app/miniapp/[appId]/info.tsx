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

import { formatLastRun } from "../../../core/cron-display";
import { loginErrorMessage, useAuth } from "../../../features/auth";
import { AppIcon } from "../../../miniapp/AppIcon";
import {
  getApp,
  listAppBindings,
  listAppEvents,
  listAppIngress,
  listAppSchedules,
  listAppServices,
  listAppWebhooks,
} from "../../../miniapp/api";
import type {
  AppBindingSummary,
  AppDetail,
  AppEventSummary,
  AppIngressSummary,
  AppScheduleSummary,
  AppServiceSummary,
  AppWebhookSummary,
} from "../../../miniapp/types";
import { color, radius } from "../../../theme";

const PERMISSION_LABEL: Record<string, string> = {
  view: "只读",
  participate: "参与",
  edit_data: "可编辑数据",
  edit_structure: "可编辑结构",
};

/** Page-facing capability tokens → user-facing labels. Unknown ones stay raw. */
const CAPABILITY_LABEL: Record<string, string> = {
  "data.read": "读取数据",
  "data.write": "编辑数据",
  "asset.read": "读取素材",
  "asset.write": "上传素材",
  "external.open": "打开外部链接",
  "chat.compose": "写消息",
  "events.read": "读取事件",
  "events.emit": "发送事件",
  "ai.generate": "AI 生成",
  "ai.agent_task": "AI 任务",
  "game.launch": "启动小游戏",
  "external.fetch": "外部服务查询",
  "external.write": "外部服务写入",
  "schedules.manage": "管理定时任务",
  "system.read": "读取系统信息",
  "system.act": "执行系统操作",
  "system.manage": "管理系统",
};

function capabilityLabel(capability: string): string {
  return CAPABILITY_LABEL[capability] ?? capability;
}

export default function MiniAppDetailScreen() {
  const { appId } = useLocalSearchParams<{ appId: string }>();
  const { ready, user, httpClient, sessionScope } = useAuth();
  const router = useRouter();

  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [integration, setIntegration] = useState<IntegrationInfo | null>(null);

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

  const isOwner =
    !!detail &&
    !!user &&
    (String(detail.owner_user_id) === String(user.id) ||
      (detail.agent_owner_user_id !== null &&
        String(detail.agent_owner_user_id) === String(user.id)));

  // Hooks must stay above the auth-gate return below.
  useEffect(() => {
    if (!isOwner || !appId || !detail) {
      return;
    }
    let cancelled = false;
    void Promise.all([
      loadOptional(listAppServices(httpClient, appId), [] as AppServiceSummary[]),
      loadOptional(listAppBindings(httpClient, appId), [] as AppBindingSummary[]),
      loadOptional(listAppEvents(httpClient, appId, 20), [] as AppEventSummary[]),
      loadOptional(listAppWebhooks(httpClient, appId), [] as AppWebhookSummary[]),
      loadOptional(listAppIngress(httpClient, appId), [] as AppIngressSummary[]),
      loadOptional(listAppSchedules(httpClient, appId), [] as AppScheduleSummary[]),
    ]).then(([services, bindings, events, webhooks, ingress, schedules]) => {
      if (!cancelled) {
        setIntegration({
          services,
          bindings,
          events,
          webhooks,
          ingress,
          schedules,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOwner, appId, detail, httpClient]);

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/miniapp");
    }
  };

  const scopeKey = sessionScope;

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Pressable onPress={goBack} hitSlop={12} style={styles.backButton}>
          <Ionicons name="chevron-back" size={26} color={color.ink} />
        </Pressable>
        <Text style={styles.title} numberOfLines={1}>
          应用信息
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
              size={56}
            />
            <View style={styles.heroBody}>
              <Text style={styles.name} numberOfLines={2}>
                {detail.name}
              </Text>
              <Text style={styles.description} numberOfLines={3}>
                {detail.description || "暂无描述"}
              </Text>
            </View>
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
                    {capabilityLabel(cap)}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}

          {integration && isOwner ? (
            <>
              {integration.services.length > 0 ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>外部服务</Text>
                  {integration.services.map((service) => (
                    <InfoRow
                      key={service.service_id}
                      title={service.name || service.service_id}
                      meta={[
                        `${service.provider} · ${service.enabled ? "启用" : "停用"}`,
                        toolCount(service) > 0
                          ? `${toolCount(service)} 个工具`
                          : "",
                      ]}
                    />
                  ))}
                </View>
              ) : null}
              {integration.bindings.length > 0 ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>数据源绑定</Text>
                  {integration.bindings.map((binding) => (
                    <InfoRow
                      key={binding.binding_id}
                      title={binding.service_id}
                      meta={[
                        `${binding.provider} · ${
                          binding.enabled ? "启用" : "停用"
                        }${binding.builtin ? " · 内置" : ""}`,
                      ]}
                    />
                  ))}
                </View>
              ) : null}
              {integration.events.length > 0 ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>最近事件</Text>
                  {integration.events.slice(0, 10).map((event) => (
                    <InfoRow
                      key={event.event_id}
                      title={event.summary || event.event_type}
                      meta={[
                        `${event.event_type} · ${event.source}`,
                        formatLastRun(event.created_at) ?? "",
                      ]}
                    />
                  ))}
                </View>
              ) : null}
              {integration.webhooks.length > 0 ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>出站 Webhook</Text>
                  {integration.webhooks.map((webhook) => (
                    <InfoRow
                      key={webhook.webhook_id}
                      title={webhook.name || webhook.webhook_id}
                      meta={[
                        webhook.url,
                        `${
                          webhook.event_types.join(" / ") || "全部事件"
                        } · ${webhook.enabled ? "启用" : "停用"}`,
                      ]}
                    />
                  ))}
                </View>
              ) : null}
              {integration.ingress.length > 0 ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>入站来源</Text>
                  {integration.ingress.map((item) => (
                    <InfoRow
                      key={item.ingress_id}
                      title={item.name || item.ingress_id}
                      meta={[
                        `${item.mode} · ${item.event_type || "全部事件"} · ${
                          item.enabled ? "启用" : "停用"
                        }`,
                      ]}
                    />
                  ))}
                </View>
              ) : null}
              {integration.schedules.length > 0 ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>定时任务</Text>
                  {integration.schedules.map((schedule) => (
                    <InfoRow
                      key={schedule.schedule_id}
                      title={scheduleLabel(schedule.action)}
                      meta={[scheduleMeta(schedule)]}
                    />
                  ))}
                </View>
              ) : null}
            </>
          ) : null}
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
    return "我的";
  }
  if (
    app.agent_owner_user_id !== null &&
    String(app.agent_owner_user_id) === String(userId)
  ) {
    return "我的 Agent";
  }
  return app.owner_username ? `共享自 ${app.owner_username}` : "共享";
}

interface IntegrationInfo {
  services: AppServiceSummary[];
  bindings: AppBindingSummary[];
  events: AppEventSummary[];
  webhooks: AppWebhookSummary[];
  ingress: AppIngressSummary[];
  schedules: AppScheduleSummary[];
}

/** One integration card hides itself when its endpoint fails (old server). */
async function loadOptional<T>(
  promise: Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await promise;
  } catch {
    return fallback;
  }
}

function toolCount(service: AppServiceSummary): number {
  return (service.read_tools?.length ?? 0) + (service.write_tools?.length ?? 0);
}

const STATUS_LABEL: Record<string, string> = { ok: "成功", error: "失败" };

function scheduleLabel(action: string): string {
  if (action === "sync_source") {
    return "同步数据源";
  }
  if (action === "snapshot_publication") {
    return "刷新公开快照";
  }
  return action;
}

function scheduleMeta(schedule: AppScheduleSummary): string {
  const seconds = schedule.interval_seconds;
  const every =
    seconds % 3600 === 0
      ? `每 ${seconds / 3600} 小时`
      : seconds % 60 === 0
        ? `每 ${seconds / 60} 分钟`
        : `每 ${seconds} 秒`;
  const status = schedule.last_status
    ? STATUS_LABEL[schedule.last_status] ?? schedule.last_status
    : null;
  const last = formatLastRun(schedule.last_run_at);
  return [every, last ? `上次 ${last}` : null, status]
    .filter(Boolean)
    .join(" · ");
}

function InfoRow({ title, meta }: { title: string; meta: string[] }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.rowLabel} numberOfLines={1}>
        {title}
      </Text>
      {meta.filter(Boolean).map((line, index) => (
        <Text key={index} style={styles.infoMeta} numberOfLines={1}>
          {line}
        </Text>
      ))}
    </View>
  );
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
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 14,
  },
  heroBody: { flex: 1, minWidth: 0 },
  name: { fontSize: 17, fontWeight: "600", color: color.ink },
  description: {
    marginTop: 4,
    fontSize: 12.5,
    color: color.muted,
    lineHeight: 18,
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
  infoRow: { paddingVertical: 7 },
  infoMeta: { marginTop: 2, fontSize: 12, color: color.muted },
  caps: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 6 },
  cap: {
    fontSize: 12,
    color: color.teal,
    backgroundColor: color.tealSoft,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
});
