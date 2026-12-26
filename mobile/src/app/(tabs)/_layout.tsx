import { useRef } from "react";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import type { BottomTabBarButtonProps } from "expo-router/tabs";
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  type ColorValue,
} from "react-native";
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
 * Tab press feedback: a short scale + fade for both platforms, plus a contained
 * teal ripple on Android. The tab bar itself stays color-only (no selected pill).
 */
function TabBarButton({
  children,
  style,
  onPress,
  onLongPress,
  onPressIn,
  onPressOut,
  ref: _innerRef,
  android_ripple: _androidRipple,
  pressColor: _pressColor,
  pressOpacity: _pressOpacity,
  hoverEffect: _hoverEffect,
  href: _href,
  ...rest
}: BottomTabBarButtonProps) {
  const scale = useRef(new Animated.Value(1)).current;
  const opacity = useRef(new Animated.Value(1)).current;

  const animate = (pressed: boolean) => {
    Animated.parallel([
      Animated.timing(scale, {
        toValue: pressed ? 0.9 : 1,
        duration: pressed ? 90 : 160,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: pressed ? 0.8 : 1,
        duration: pressed ? 90 : 160,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();
  };

  return (
    <Pressable
      {...rest}
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={(event) => {
        animate(true);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        animate(false);
        onPressOut?.(event);
      }}
      android_ripple={{ color: "rgba(15,118,110,0.10)", borderless: false }}
      style={style}
    >
      <Animated.View
        style={[
          styles.pressContent,
          { opacity, transform: [{ scale }] },
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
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
        tabBarButton: ({ ref: _ref, ...props }) => (
          <TabBarButton {...props} />
        ),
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
        name="tasks"
        options={{
          title: "任务",
          tabBarIcon: ({ color }) => (
            <TabIcon name="clipboard-outline" color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="discover"
        options={{
          title: "发现",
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

const styles = StyleSheet.create({
  pressContent: {
    alignItems: "center",
    justifyContent: "center",
  },
});
