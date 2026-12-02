import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useFocusEffect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { ScreenHeader } from "../../components/ScreenHeader";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { AppIcon } from "../../miniapp/AppIcon";
import { listApps } from "../../miniapp/api";
import type { AppSummary } from "../../miniapp/types";
import { color, radius } from "../../theme";

type FilterKey = "all" | "mine" | "shared" | "agent";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "mine", label: "我的" },
  { key: "shared", label: "共享" },
  { key: "agent", label: "托管" },
];

const RECENT_LIMIT = 5;

export default function MiniAppScreen() {
  const { ready, user, httpClient, sessionScope } = useAuth();
  const router = useRouter();

  const [apps, setApps] = useState<AppSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [previewNonce, setPreviewNonce] = useState(0);
  const loadedRef = useRef(false);

  const scopeKey = sessionScope;
  const recentKey = `octop.recentApps.${scopeKey}`;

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
        const rows = await listApps(httpClient);
        console.log("[apps] loaded", rows.length);
        setApps(rows);
        loadedRef.current = true;
      } catch (err) {
        console.log("[apps] failed", err);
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

  useEffect(() => {
    void AsyncStorage.getItem(recentKey)
      .then((raw) => {
        if (!raw) {
          return;
        }
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setRecentIds(
            parsed.filter((value): value is string => typeof value === "string"),
          );
        }
      })
      .catch(() => undefined);
  }, [recentKey]);

  const ownerOf = useCallback(
    (app: AppSummary): FilterKey => {
      if (String(app.owner_user_id) === String(user?.id)) {
        return "mine";
      }
      // Agent-hosted is the read-only fallback; an explicit collaborator
      // grant (edit_data/edit_structure) is a sharing relationship instead.
      if (
        app.agent_owner_user_id !== null &&
        String(app.agent_owner_user_id) === String(user?.id) &&
        app.permission === "view"
      ) {
        return "agent";
      }
      return "shared";
    },
    [user?.id],
  );

  const counts = useMemo(() => {
    const next: Record<FilterKey, number> = {
      all: apps.length,
      mine: 0,
      shared: 0,
      agent: 0,
    };
    for (const app of apps) {
      next[ownerOf(app)] += 1;
    }
    return next;
  }, [apps, ownerOf]);

  const visible = useMemo(() => {
    const terms = query
      .toLowerCase()
      .replace(/　/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return apps.filter((app) => {
      const owner = ownerOf(app);
      if (filter !== "all" && owner !== filter) {
        return false;
      }
      if (terms.length === 0) {
        return true;
      }
      // Every term must match one of the visible fields. Covers name,
      // description, owner/agent, app id and the labels shown on the card.
      const ownershipLabel =
        owner === "mine"
          ? "我建的 我的"
          : owner === "agent"
            ? "Agent 托管 我 Agent 上的"
            : "共享给我的 共享";
      const haystack = [
        app.name,
        app.description,
        app.owner_username,
        app.agent_name,
        app.agent_id,
        app.app_id,
        app.permission === "view" ? "只读" : "可编辑",
        metaLabel(app, owner),
        ownershipLabel,
      ]
        .join(" ")
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [apps, filter, ownerOf, query]);

  const recentApps = useMemo(
    () =>
      recentIds
        .map((id) => apps.find((app) => app.app_id === id))
        .filter((app): app is AppSummary => app !== undefined)
        .slice(0, RECENT_LIMIT),
    [apps, recentIds],
  );

  const remember = (appId: string) => {
    const next = [appId, ...recentIds.filter((id) => id !== appId)].slice(
      0,
      RECENT_LIMIT,
    );
    setRecentIds(next);
    void AsyncStorage.setItem(recentKey, JSON.stringify(next)).catch(
      () => undefined,
    );
  };

  const openApp = (app: AppSummary) => {
    remember(app.app_id);
    router.push({
      pathname: "/miniapp/[appId]",
      params: { appId: app.app_id, name: app.name },
    });
  };

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const sectionLabel =
    FILTERS.find((item) => item.key === filter)?.label ?? "全部";

  const header = (
    <View>
      <View style={styles.searchWrap}>
        <Ionicons name="search-outline" size={17} color={color.faint} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索小程序"
          placeholderTextColor={color.faint}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {query ? (
          <Pressable
            onPress={() => setQuery("")}
            hitSlop={8}
            accessibilityLabel="清空搜索"
          >
            <Ionicons name="close-circle" size={17} color={color.disabled} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filters}
      >
        {FILTERS.map((item) => {
          const active = filter === item.key;
          return (
            <Pressable
              key={item.key}
              onPress={() => setFilter(item.key)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {item.label} {counts[item.key]}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {filter === "all" && !query.trim() && recentApps.length > 0 ? (
        <View style={styles.recent}>
          <View style={styles.recentTitleRow}>
            <Ionicons name="time-outline" size={13} color={color.muted} />
            <Text style={styles.sectionTitle}>最近使用</Text>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.recentRow}
          >
            {recentApps.map((app) => (
              <Pressable
                key={app.app_id}
                style={styles.recentItem}
                onPress={() => openApp(app)}
              >
                <AppIcon
                  key={`${scopeKey}:${previewNonce}:${app.app_id}`}
                  app={app}
                  httpClient={httpClient}
                  scopeKey={scopeKey}
                  cacheNonce={previewNonce}
                  size={44}
                />
                <Text style={styles.recentName} numberOfLines={1}>
                  {app.name}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {filter !== "all" || query.trim() ? (
        <View style={styles.sectionRow}>
          <Text style={styles.sectionTitle}>
            {query.trim() ? "搜索结果" : sectionLabel}
          </Text>
          <Text style={styles.sectionCount}>{visible.length}</Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScreenHeader title="小程序" />
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : error && apps.length === 0 ? (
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
            style={styles.fill}
            data={visible}
            keyExtractor={(item) => item.app_id}
            contentContainerStyle={styles.list}
            ListHeaderComponent={header}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                tintColor={color.teal}
                colors={[color.teal]}
                onRefresh={() => {
                  setRefreshing(true);
                  setPreviewNonce((value) => value + 1);
                  void load(false);
                }}
              />
            }
            ListEmptyComponent={
              <View style={styles.empty}>
                <Ionicons name="grid-outline" size={34} color={color.faint} />
                <Text style={styles.emptyTitle}>
                  {apps.length ? "没有匹配的小程序" : "还没有小程序"}
                </Text>
                <Text style={styles.emptyCopy}>
                  {apps.length
                    ? "换个关键词或归属筛选试试。"
                    : "让专家帮你建一个，或导入一张表格。"}
                </Text>
                {!apps.length ? (
                  <Pressable
                    style={styles.primary}
                    onPress={() => router.push("/experts")}
                  >
                    <Text style={styles.primaryText}>去专家页创建</Text>
                  </Pressable>
                ) : null}
              </View>
            }
            renderItem={({ item }) => (
              <Pressable
                style={styles.row}
                onPress={() => openApp(item)}
                accessibilityLabel={`打开 ${item.name}`}
              >
                <AppIcon
                  key={`${scopeKey}:${previewNonce}:${item.app_id}`}
                  app={item}
                  httpClient={httpClient}
                  scopeKey={scopeKey}
                  cacheNonce={previewNonce}
                  size={48}
                />
                <View style={styles.rowBody}>
                  <View style={styles.rowTitleRow}>
                    <Text style={styles.name} numberOfLines={1}>
                      {item.name}
                    </Text>
                    {item.permission === "view" ? (
                      <Text style={styles.readonly}>只读</Text>
                    ) : null}
                  </View>
                  {item.description ? (
                    <Text style={styles.description} numberOfLines={1}>
                      {item.description}
                    </Text>
                  ) : null}
                  <Text style={styles.meta} numberOfLines={1}>
                    {item.agent_name || metaLabel(item, ownerOf(item))} ·{" "}
                    {item.row_count} 行
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={color.faint} />
              </Pressable>
            )}
          />
        </>
      )}
    </SafeAreaView>
  );
}

function metaLabel(app: AppSummary, owner: FilterKey): string {
  if (owner === "mine") {
    return "我的";
  }
  if (owner === "agent") {
    return "托管";
  }
  return "共享";
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  titleRow: {
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 17, fontWeight: "600", color: color.ink },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    height: 42,
    borderRadius: radius.row,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  searchInput: { flex: 1, fontSize: 14, color: color.ink },
  filters: { paddingVertical: 12, gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.chip,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  chipActive: { backgroundColor: color.teal, borderColor: color.teal },
  chipText: { fontSize: 12, color: color.textSecondary },
  chipTextActive: { color: color.white, fontWeight: "600" },
  recent: { marginBottom: 6 },
  recentTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingTop: 2,
    paddingBottom: 8,
  },
  sectionTitle: { fontSize: 12, color: color.muted },
  recentRow: { gap: 12 },
  recentItem: { width: 64, alignItems: "center" },
  recentName: {
    marginTop: 5,
    fontSize: 11,
    color: color.textSecondary,
    maxWidth: 64,
    textAlign: "center",
  },
  sectionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 8,
    paddingBottom: 8,
  },
  sectionCount: { fontSize: 11, color: color.faint },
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
  rowTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 15, fontWeight: "600", color: color.ink },
  readonly: {
    fontSize: 9,
    color: color.muted,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
  },
  description: { marginTop: 3, fontSize: 12, color: color.muted, lineHeight: 17 },
  meta: { marginTop: 4, fontSize: 11, color: color.faint },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  banner: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 10,
    borderRadius: radius.control,
    backgroundColor: color.dangerSoft,
    color: color.danger,
    fontSize: 13,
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
  empty: { paddingTop: 54, alignItems: "center", paddingHorizontal: 24 },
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
  primary: {
    marginTop: 16,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: radius.control,
    backgroundColor: color.teal,
  },
  primaryText: { color: color.white, fontSize: 13, fontWeight: "600" },
});
