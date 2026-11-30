import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import { StyleSheet, type ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color } from "../../theme";

type IoniconName = keyof typeof Ionicons.glyphMap;

function TabIcon({
  name,
  color: tint,
}: {
  name: IoniconName;
  color: ColorValue;
}) {
  return (
    <Ionicons
      name={name}
      size={24}
      color={typeof tint === "string" ? tint : color.muted}
    />
  );
}

/**
 * WeChat-style fixed tab bar: full width, opaque surface, one hairline top
 * border, no floating capsule or active pill. Active state is color only.
 */
export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const bottom = Math.max(insets.bottom, 8);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: color.teal,
        tabBarInactiveTintColor: color.muted,
        tabBarHideOnKeyboard: true,
        tabBarAllowFontScaling: false,
        tabBarLabelStyle: {
          fontSize: 10,
          fontWeight: "500",
          marginTop: 1,
          marginBottom: 0,
        },
        tabBarIconStyle: { marginTop: 0 },
        tabBarItemStyle: { paddingVertical: 0 },
        tabBarStyle: {
          height: 54 + bottom,
          paddingTop: 6,
          paddingBottom: bottom,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: color.line,
          backgroundColor: color.surface,
          elevation: 0,
          shadowOpacity: 0,
        },
      }}
    >
      <Tabs.Screen
        name="chat"
        options={{
          title: "对话",
          tabBarIcon: ({ color }) => (
            <TabIcon name="chatbubbles-outline" color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="experts"
        options={{
          title: "专家",
          tabBarIcon: ({ color }) => (
            <TabIcon name="people-outline" color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="miniapp"
        options={{
          title: "小程序",
          tabBarIcon: ({ color }) => (
            <TabIcon name="grid-outline" color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: "我的",
          tabBarIcon: ({ color }) => (
            <TabIcon name="person-circle-outline" color={color} />
          ),
        }}
      />
    </Tabs>
  );
}
