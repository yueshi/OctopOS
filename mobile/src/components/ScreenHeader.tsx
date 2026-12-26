import { Pressable, StyleSheet, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";

import { color } from "../theme";

/**
 * Back arrow + centered title for stack screens pushed from the 发现 tab.
 * Falls back to the discover tab when there is no navigation history.
 */
export function ScreenHeader({
  title,
  fallback = "/(tabs)/discover",
}: {
  title: string;
  fallback?: string;
}) {
  const router = useRouter();
  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(fallback as never);
    }
  };

  return (
    <View style={styles.header}>
      <Pressable
        onPress={goBack}
        hitSlop={12}
        style={styles.back}
        accessibilityRole="button"
        accessibilityLabel="返回"
      >
        <Ionicons name="chevron-back" size={26} color={color.ink} />
      </Pressable>
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    backgroundColor: color.canvas,
  },
  back: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    marginLeft: 4,
    textAlign: "center",
    marginRight: 32,
    fontSize: 17,
    fontWeight: "600",
    color: color.ink,
  },
});
