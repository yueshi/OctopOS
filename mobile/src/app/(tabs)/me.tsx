import { useCallback, useEffect, useRef, useState } from "react";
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
import Constants from "expo-constants";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { Redirect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AuthApi } from "../../core/api/auth";
import { useAuth } from "../../features/auth";
import { color, radius } from "../../theme";

type HealthState = "checking" | "ok" | "error";

function Row({
  icon,
  label,
  value,
  onPress,
  onLongPress,
  right,
  valueColor,
  last,
  accessibilityLabel,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  onPress?: () => void;
  onLongPress?: () => void;
  right?: React.ReactNode;
  valueColor?: string;
  /** Last row in a card: drop the bottom hairline. */
  last?: boolean;
  accessibilityLabel?: string;
}) {
  const body = (
    <View style={[styles.row, last ? styles.rowLast : null]}>
      <View style={styles.rowIcon}>
        <Ionicons name={icon} size={18} color={color.teal} />
      </View>
      <View style={styles.rowBody}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text
          style={[styles.rowValue, valueColor ? { color: valueColor } : null]}
          numberOfLines={2}
          selectable
        >
          {value}
        </Text>
      </View>
      {right ??
        (onPress ? (
          <Ionicons name="chevron-forward" size={18} color={color.faint} />
        ) : null)}
    </View>
  );
  if (!onPress) {
    return body;
  }
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={400}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
    >
      {body}
    </Pressable>
  );
}

/** Portrait presets copied from dashboard/src/assets/avatars — keep in sync. */
const PRESET_AVATARS: Record<string, number> = {
  admin: require("../../../assets/avatars/admin.png"),
  staff: require("../../../assets/avatars/staff.png"),
  doctor: require("../../../assets/avatars/doctor.png"),
  nurse: require("../../../assets/avatars/nurse.png"),
  student: require("../../../assets/avatars/student.png"),
  teacher: require("../../../assets/avatars/teacher.png"),
  support: require("../../../assets/avatars/support.png"),
  ops: require("../../../assets/avatars/ops.png"),
  finance: require("../../../assets/avatars/finance.png"),
  boss: require("../../../assets/avatars/boss.png"),
};

/** Icon-only preset ids from the web profile (fallback when no photo is set). */
const AVATAR_ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  user: "person-outline",
  admin: "shield-checkmark-outline",
  staff: "briefcase-outline",
  doctor: "medkit-outline",
  nurse: "heart-outline",
  student: "school-outline",
  teacher: "easel-outline",
  support: "headset-outline",
  ops: "construct-outline",
  finance: "cash-outline",
  boss: "ribbon-outline",
  member: "people-outline",
  award: "trophy-outline",
  terminal: "terminal-outline",
  pen: "create-outline",
  chart: "stats-chart-outline",
  headset: "headset-outline",
  wrench: "build-outline",
  scale: "scale-outline",
};

export default function MeScreen() {
  const { ready, user, baseUrl, token, httpClient, logout } = useAuth();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<HealthState>("checking");
  const [copied, setCopied] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const checkHealth = useCallback(async () => {
    if (!user) {
      return;
    }
    setHealth("checking");
    try {
      const status = await new AuthApi(httpClient).health();
      setHealth(status.ok ? "ok" : "error");
    } catch {
      setHealth("error");
    }
  }, [httpClient, user]);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  useEffect(
    () => () => {
      if (copyTimer.current) {
        clearTimeout(copyTimer.current);
      }
    },
    [],
  );

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.avatar_url]);

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const displayName = user?.display_name || user?.username || "未登录";
  const initial = displayName.slice(0, 1);

  const avatarUrl = user?.avatar_url?.trim() ?? "";
  const avatarUri =
    avatarUrl && baseUrl
      ? /^https?:\/\//i.test(avatarUrl)
        ? avatarUrl
        : `${baseUrl}${avatarUrl}`
      : "";
  const avatarHeaders =
    avatarUri && baseUrl && avatarUri.startsWith(baseUrl) && token
      ? { Authorization: `Bearer ${token}` }
      : undefined;
  const presetAvatar = user?.avatar_icon
    ? PRESET_AVATARS[user.avatar_icon]
    : undefined;
  const avatarIcon =
    !presetAvatar && user?.avatar_icon
      ? (AVATAR_ICONS[user.avatar_icon] ?? "person-outline")
      : null;
  const roleLabel =
    user?.role === "admin" ? "管理员" : user?.role === "user" ? "成员" : user?.role || "成员";
  const version = Constants.expoConfig?.version ?? "0.1.0";

  const copyServer = async () => {
    if (!baseUrl) {
      return;
    }
    try {
      await Clipboard.setStringAsync(baseUrl);
      setCopied(true);
      if (copyTimer.current) {
        clearTimeout(copyTimer.current);
      }
      copyTimer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      Alert.alert("复制失败", "请长按服务器地址手动复制");
    }
  };

  const signOut = () => {
    Alert.alert(
      "退出登录",
      "退出后需要重新登录；其他已保存账号会保留。",
      [
        { text: "取消", style: "cancel" },
        {
          text: "退出",
          style: "destructive",
          onPress: () => {
            setBusy(true);
            void logout()
              .then(() => router.replace("/login"))
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>我的</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.profileCard}>
          <View style={styles.avatar}>
            {presetAvatar ? (
              <Image
                source={presetAvatar}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
              />
            ) : avatarIcon ? (
              <Ionicons name={avatarIcon} size={30} color={color.launch} />
            ) : (
              <Text style={styles.avatarText}>{initial}</Text>
            )}
            {avatarUri && !avatarFailed ? (
              <Image
                source={{ uri: avatarUri, headers: avatarHeaders }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                transition={120}
                onError={() => setAvatarFailed(true)}
              />
            ) : null}
          </View>
          <View style={styles.profileBody}>
            <Text style={styles.name} numberOfLines={1}>
              {displayName}
            </Text>
            <View style={styles.profileMeta}>
              <Text style={styles.username} numberOfLines={1}>
                @{user?.username ?? "-"}
              </Text>
              <View style={styles.rolePill}>
                <Text style={styles.roleText}>{roleLabel}</Text>
              </View>
            </View>
          </View>
        </View>

        <Text style={styles.sectionTitle}>服务</Text>
        <View style={styles.card}>
          <Row
            icon="server-outline"
            label="账号与服务器"
            value={
              baseUrl
                ? `@${user?.username ?? "-"} · ${baseUrl.replace(/^https?:\/\//, "")}`
                : "-"
            }
            onPress={() => router.push("/accounts")}
            onLongPress={() => void copyServer()}
            accessibilityLabel="账号与服务器，长按复制服务器地址"
            right={
              <Ionicons
                name={copied ? "checkmark-circle" : "chevron-forward"}
                size={18}
                color={copied ? color.success : color.faint}
              />
            }
          />
          <Row
            icon="pulse-outline"
            label="连接状态"
            value={
              health === "checking"
                ? "检测中…"
                : health === "ok"
                  ? "服务正常"
                  : "无法连接"
            }
            valueColor={
              health === "ok"
                ? color.success
                : health === "error"
                  ? color.danger
                  : color.muted
            }
            onPress={() => void checkHealth()}
            accessibilityLabel="重新检测连接状态"
            last
            right={
              health === "checking" ? (
                <ActivityIndicator size="small" color={color.teal} />
              ) : (
                <Ionicons name="refresh-outline" size={18} color={color.faint} />
              )
            }
          />
        </View>

        {user?.role === "admin" ? (
          <>
            <Text style={styles.sectionTitle}>管理员</Text>
            <View style={styles.card}>
              <Row
                icon="terminal-outline"
                label="终端"
                value="远程访问专家工作区 shell"
                onPress={() => router.push("/terminal")}
                accessibilityLabel="打开终端"
                last
              />
            </View>
          </>
        ) : null}

        <Text style={styles.sectionTitle}>关于</Text>
        <View style={styles.card}>
          <Row icon="sparkles-outline" label="产品" value="智总管 · OctopOS" />
          <Row
            icon="information-circle-outline"
            label="版本"
            value={version}
            last
          />
        </View>

        <Pressable
          style={[styles.logout, busy && styles.logoutDisabled]}
          onPress={signOut}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color={color.danger} />
          ) : (
            <Text style={styles.logoutText}>退出登录</Text>
          )}
        </Pressable>
      </ScrollView>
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
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  profileCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 18,
    marginBottom: 18,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: color.teal,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarText: { color: color.launch, fontSize: 26, fontWeight: "700" },
  profileBody: { flex: 1, marginLeft: 14, minWidth: 0 },
  name: { fontSize: 20, fontWeight: "700", color: color.ink },
  profileMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 5,
  },
  username: { fontSize: 13, color: color.muted, flexShrink: 1 },
  rolePill: {
    backgroundColor: color.tealSoft,
    borderRadius: radius.chip,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  roleText: { color: color.teal, fontSize: 11, fontWeight: "600" },
  sectionTitle: {
    marginHorizontal: 4,
    marginBottom: 8,
    marginTop: 2,
    fontSize: 12,
    color: color.muted,
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: 14,
    marginBottom: 18,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
    gap: 12,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: color.tealWash,
    alignItems: "center",
    justifyContent: "center",
  },
  rowLast: { borderBottomWidth: 0 },
  rowBody: { flex: 1, minWidth: 0 },
  rowLabel: { fontSize: 14, color: color.ink, fontWeight: "500" },
  rowValue: { marginTop: 3, fontSize: 12, color: color.muted },
  logout: {
    height: 48,
    borderRadius: radius.control,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.dangerLine,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  logoutDisabled: { opacity: 0.6 },
  logoutText: { color: color.danger, fontSize: 16, fontWeight: "600" },
});
