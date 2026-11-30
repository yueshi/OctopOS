import { Redirect } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useAuth } from "../features/auth";
import { color } from "../theme";

export default function IndexScreen() {
  const { ready, user } = useAuth();

  if (!ready) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={color.teal} />
      </View>
    );
  }

  return <Redirect href={user ? "/(tabs)/experts" : "/login"} />;
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.launch,
  },
});
