import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "../../features/auth";
import { TerminalWebView } from "../../terminal/TerminalWebView";
import { color } from "../../theme";

export default function TerminalScreen() {
  const { ready, user } = useAuth();
  const router = useRouter();
  const { agentId, name } = useLocalSearchParams<{
    agentId?: string;
    name?: string;
  }>();

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  const isAdmin = user?.role === "admin";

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
        <View style={styles.headerBody}>
          <Text style={styles.title} numberOfLines={1}>
            {name || agentId || "终端"}
          </Text>
          <Text style={styles.subtitle}>管理员终端 · 专家工作区</Text>
        </View>
      </View>

      {!ready ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.teal} />
        </View>
      ) : !agentId || !isAdmin ? (
        <View style={styles.center}>
          <Ionicons name="lock-closed-outline" size={30} color={color.faint} />
          <Text style={styles.blockedText}>
            {!agentId ? "缺少专家 ID" : "仅管理员可以访问终端"}
          </Text>
        </View>
      ) : (
        <TerminalWebView agentId={agentId} />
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
    backgroundColor: color.canvas,
  },
  back: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  headerBody: { flex: 1 },
  title: { fontSize: 16, fontWeight: "600", color: color.ink },
  subtitle: { marginTop: 1, fontSize: 11, color: color.muted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8 },
  blockedText: { fontSize: 13, color: color.muted },
});
