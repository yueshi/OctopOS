import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { LaunchGate } from "../components/LaunchGate";
import { AuthProvider } from "../features/auth";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <LaunchGate>
          <Stack screenOptions={{ headerShown: false }} />
        </LaunchGate>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
