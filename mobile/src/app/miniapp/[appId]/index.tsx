import { StyleSheet, Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "../../../features/auth";
import { WebViewHost } from "../../../miniapp/WebViewHost";
import { color } from "../../../theme";

export default function MiniAppRunScreen() {
  const { appId, name } = useLocalSearchParams<{
    appId: string;
    name?: string;
  }>();
  const { ready, user } = useAuth();
  const router = useRouter();

  if (ready && !user) {
    return <Redirect href="/login" />;
  }

  if (!appId) {
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.error}>缺少 appId</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      <WebViewHost
        appId={appId}
        appName={name}
        onInfo={() =>
          router.push({
            pathname: "/miniapp/[appId]/info",
            params: { appId, name },
          })
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.canvas,
  },
  error: { color: color.danger },
});
