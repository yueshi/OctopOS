import { useEffect, useRef, useState, type ReactNode } from "react";
import { StatusBar } from "expo-status-bar";
import { Animated, StyleSheet, View } from "react-native";

import { useAuth } from "../features/auth";
import { color } from "../theme";
import { BrandSplash } from "./BrandSplash";

/**
 * Keeps the branded launch screen up until auth restore finishes and the
 * animation has had a moment to play. The navigator mounts behind the overlay
 * so deep links and the initial route are preserved.
 */
export function LaunchGate({ children }: { children: ReactNode }) {
  const { ready } = useAuth();
  const [minElapsed, setMinElapsed] = useState(false);
  const [visible, setVisible] = useState(true);
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const timer = setTimeout(() => setMinElapsed(true), 1000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!visible || !ready || !minElapsed) {
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: 0,
      duration: 280,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) {
        setVisible(false);
      }
    });
    return () => animation.stop();
  }, [minElapsed, opacity, ready, visible]);

  return (
    <View style={styles.root}>
      {children}
      <StatusBar style="dark" />
      {visible ? (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              opacity,
              transform: [
                {
                  scale: opacity.interpolate({
                    inputRange: [0, 1],
                    outputRange: [1.04, 1],
                  }),
                },
              ],
            },
          ]}
          pointerEvents="auto"
        >
          <BrandSplash />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.launch },
});
