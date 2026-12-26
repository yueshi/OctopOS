import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useFocusEffect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { ScreenHeader } from "../components/ScreenHeader";
import type { SavedAccount, SavedServer } from "../core/servers";
import { loginErrorMessage, useAuth } from "../features/auth";
import {
  MAX_SERVERS,
  forgetAccount,
  forgetServer,
  getAccountToken,
  loadServers,
} from "../features/server-store";
import { color, radius } from "../theme";

/** Saved servers/accounts, grouped by server. One tap switches. */
export default function AccountsScreen() {
  const { ready, user, baseUrl, switchAccount } = useAuth();
  const router = useRouter();
  const [servers, setServers] = useState<SavedServer[]>([]);
  const [hasToken, setHasToken] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    const rows = await loadServers();
    const flags: Record<string, boolean> = {};
    await Promise.all(
      rows.flatMap((server) =>
        server.accounts.map(async (account) => {
          const token = await getAccountToken(account.userId).catch(
            () => null,
          );
          flags[`${server.url}|${account.userId}`] = !!token;
        }),
      ),
    );
    setServers(rows);
    setHasToken(flags);
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const isActive = (url: string, account: SavedAccount) =>
    !!user && url === baseUrl && String(user.id) === account.userId;

  const switchTo = async (url: string, account: SavedAccount) => {
    if (isActive(url, account)) {
      return;
    }
    setBusyKey(`${url}|${account.userId}`);
    try {
      const result = await switchAccount(url, account.userId);
      if (result === "ok") {
        router.replace("/(tabs)/chat");
        return;
      }
      router.push({
        pathname: "/login",
        params: { add: "1", server: url, username: account.username },
      });
    } catch (err) {
      Alert.alert("切换失败", loginErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const confirmRemoveServer = (server: SavedServer) => {
    if (user && server.url === baseUrl) {
      Alert.alert("无法移除", "当前正在使用该服务器，请先切换到其他账号。");
      return;
    }
    Alert.alert("移除服务器", `将删除 ${server.url} 及其已保存账号。`, [
      { text: "取消", style: "cancel" },
      {
        text: "移除",
        style: "destructive",
        onPress: () => {
          void forgetServer(server.url).then(load).catch(() => undefined);
        },
      },
    ]);
  };

  const confirmRemoveAccount = (
    server: SavedServer,
    account: SavedAccount,
  ) => {
    if (isActive(server.url, account)) {
      Alert.alert("无法移除", "当前账号正在使用，请先切换或退出登录。");
      return;
    }
    Alert.alert(
      "移除账号",
      `将删除 ${server.url} 上 ${account.username} 的登录态。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "移除",
          style: "destructive",
          onPress: () => {
            void forgetAccount(server.url, account.userId)
              .then(load)
              .catch(() => undefined);
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <ScreenHeader title="账号与服务器" />
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {servers.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="server-outline" size={30} color={color.faint} />
              <Text style={styles.emptyTitle}>还没有保存的服务器</Text>
            </View>
          ) : (
            servers.map((server) => (
              <View key={server.url} style={styles.card}>
                <Pressable
                  onLongPress={() => confirmRemoveServer(server)}
                  delayLongPress={400}
                  style={styles.serverHeader}
                >
                  <View style={styles.serverBody}>
                    <Text style={styles.serverUrl} numberOfLines={1}>
                      {server.label ||
                        server.url.replace(/^https?:\/\//, "")}
                    </Text>
                    <Text style={styles.serverMeta} numberOfLines={1}>
                      {server.url}
                    </Text>
                  </View>
                  {user && server.url === baseUrl ? (
                    <Text style={styles.serverTag}>当前</Text>
                  ) : null}
                </Pressable>
                {server.accounts.length === 0 ? (
                  <Text style={styles.noAccounts}>还没有保存的账号</Text>
                ) : (
                  server.accounts.map((account, index) => {
                    const current = isActive(server.url, account);
                    const key = `${server.url}|${account.userId}`;
                    const token = hasToken[key] === true;
                    return (
                      <Pressable
                        key={account.userId}
                        onPress={() => void switchTo(server.url, account)}
                        onLongPress={() =>
                          confirmRemoveAccount(server, account)
                        }
                        delayLongPress={400}
                        disabled={busyKey !== null}
                        style={[
                          styles.accountRow,
                          index === server.accounts.length - 1 &&
                            styles.accountRowLast,
                        ]}
                        accessibilityLabel={
                          current
                            ? `当前账号 ${account.username}`
                            : `切换到 ${account.username}`
                        }
                      >
                        <View style={styles.avatar}>
                          <Text style={styles.avatarText}>
                            {(account.displayName || account.username).slice(
                              0,
                              1,
                            )}
                          </Text>
                        </View>
                        <View style={styles.accountBody}>
                          <Text style={styles.accountName} numberOfLines={1}>
                            {account.displayName || account.username}
                          </Text>
                          <Text style={styles.accountMeta} numberOfLines={1}>
                            @{account.username}
                          </Text>
                        </View>
                        {busyKey === key ? (
                          <ActivityIndicator size="small" color={color.teal} />
                        ) : current ? (
                          <Ionicons
                            name="checkmark"
                            size={20}
                            color={color.teal}
                          />
                        ) : token ? (
                          <Text style={styles.switchText}>切换</Text>
                        ) : (
                          <Text style={styles.needLogin}>需登录</Text>
                        )}
                      </Pressable>
                    );
                  })
                )}
              </View>
            ))
          )}

          <Pressable
            style={styles.addButton}
            onPress={() =>
              router.push({ pathname: "/login", params: { add: "1" } })
            }
          >
            <Ionicons name="add" size={18} color={color.teal} />
            <Text style={styles.addText}>添加账号/服务器</Text>
          </Pressable>

          <Text style={styles.hint}>
            最多保留 {MAX_SERVERS}{" "}
            个服务器，新增时自动移除最久未用的一个。登录态过期后需重新输入密码。
          </Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    marginBottom: 12,
    overflow: "hidden",
  },
  serverHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: color.surfaceMuted,
    gap: 8,
  },
  serverBody: { flex: 1, minWidth: 0 },
  serverUrl: { fontSize: 14, fontWeight: "600", color: color.ink },
  serverMeta: { marginTop: 2, fontSize: 11, color: color.muted },
  serverTag: {
    fontSize: 11,
    color: color.teal,
    backgroundColor: color.tealSoft,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.chip,
    overflow: "hidden",
  },
  noAccounts: { padding: 14, fontSize: 13, color: color.muted },
  accountRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.lineSoft,
  },
  accountRowLast: {},
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: color.tealSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontSize: 15, fontWeight: "600", color: color.teal },
  accountBody: { flex: 1, minWidth: 0 },
  accountName: { fontSize: 15, fontWeight: "500", color: color.ink },
  accountMeta: { marginTop: 2, fontSize: 12, color: color.muted },
  switchText: { fontSize: 13, color: color.teal, fontWeight: "600" },
  needLogin: { fontSize: 12, color: color.warning },
  addButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 48,
    borderRadius: radius.control,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  addText: { fontSize: 14, color: color.teal, fontWeight: "600" },
  emptyCard: {
    alignItems: "center",
    paddingVertical: 40,
    borderRadius: radius.card,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    marginBottom: 12,
  },
  emptyTitle: { marginTop: 10, fontSize: 14, color: color.muted },
  hint: {
    marginTop: 14,
    marginHorizontal: 4,
    fontSize: 11,
    color: color.faint,
    lineHeight: 17,
  },
});
