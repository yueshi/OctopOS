import { Stack } from "expo-router";

import { WebViewSpike } from "../spike/WebViewSpike";

export default function SpikeRoute() {
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "WebView Spike" }} />
      <WebViewSpike />
    </>
  );
}
