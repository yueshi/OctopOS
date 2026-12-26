import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { LaunchGate } from "../components/LaunchGate";
import { AuthProvider } from "../features/auth";

// Crossfade the native splash into the JS BrandSplash instead of a hard cut.
SplashScreen.setOptions({ fade: true, duration: 200 });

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
