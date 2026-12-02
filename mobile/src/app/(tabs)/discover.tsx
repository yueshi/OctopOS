import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { color, radius } from "../../theme";

interface DiscoverRow {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  route: string;
}

const GROUPS: { key: string; rows: DiscoverRow[] }[] = [
  {
    key: "miniapp",
    rows: [{ label: "小程序", icon: "grid-outline", route: "/miniapp" }],
  },
  {
    key: "experts",
    rows: [
      { label: "专家", icon: "people-outline", route: "/experts" },
      { label: "技能", icon: "sparkles-outline", route: "/skills" },
      { label: "连接器", icon: "link-outline", route: "/connectors" },
    ],
  },
  {
    key: "knowledge",
    rows: [{ label: "资料库", icon: "library-outline", route: "/knowledge" }],
  },
];

/** Pure navigation: each target page loads its own data. */
export default function DiscoverScreen() {
  const router = useRouter();

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>发现</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        {GROUPS.map((group) => (
          <View key={group.key} style={styles.card}>
            {group.rows.map((row, index) => (
              <Pressable
                key={row.route}
                onPress={() => router.push(row.route as never)}
                style={[
                  styles.row,
                  index === group.rows.length - 1 && styles.rowLast,
                ]}
                accessibilityRole="button"
                accessibilityLabel={row.label}
              >
                <Ionicons name={row.icon} size={20} color={color.ink} />
                <Text style={styles.rowLabel}>{row.label}</Text>
                <Ionicons
                  name="chevron-forward"
                  size={18}
                  color={color.faint}
                />
              </Pressable>
            ))}
          </View>
        ))}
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
  },
  title: { fontSize: 17, fontWeight: "600", color: color.ink },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    marginBottom: 14,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    height: 56,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineSoft,
  },
  rowLast: { borderBottomWidth: 0 },
  rowLabel: { flex: 1, fontSize: 16, color: color.ink },
});
