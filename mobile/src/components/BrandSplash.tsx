import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Image } from "expo-image";

import { color } from "../theme";

const MASCOTS = [
  require("../../assets/mascot-peek.webp"),
  require("../../assets/mascot-type.webp"),
];
const LOGO = require("../../assets/logo-horizontal-dark.png");

function dotSequence(value: Animated.Value) {
  return Animated.sequence([
    Animated.timing(value, {
      toValue: 1,
      duration: 260,
      useNativeDriver: true,
    }),
    Animated.timing(value, {
      toValue: 0.25,
      duration: 260,
      useNativeDriver: true,
    }),
    Animated.delay(280),
  ]);
}

export function BrandSplash() {
  const [mascotIndex, setMascotIndex] = useState(0);
  const float = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const dot1 = useRef(new Animated.Value(0.25)).current;
  const dot2 = useRef(new Animated.Value(0.25)).current;
  const dot3 = useRef(new Animated.Value(0.25)).current;

  useEffect(() => {
    const mascotLoop = Animated.loop(
      Animated.parallel([
        Animated.sequence([
          Animated.timing(float, {
            toValue: 1,
            duration: 1700,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(float, {
            toValue: 0,
            duration: 1700,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ]),
        Animated.sequence([
          Animated.timing(pulse, {
            toValue: 1,
            duration: 900,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(pulse, {
            toValue: 0,
            duration: 900,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ]),
      ]),
    );
    const dotsLoop = Animated.loop(
      Animated.stagger(150, [
        dotSequence(dot1),
        dotSequence(dot2),
        dotSequence(dot3),
      ]),
    );
    mascotLoop.start();
    dotsLoop.start();
    return () => {
      mascotLoop.stop();
      dotsLoop.stop();
    };
  }, [dot1, dot2, dot3, float, pulse]);

  const mascotY = float.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -7],
  });
  const mascotScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.035],
  });
  const haloOpacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.18, 0.42],
  });
  const haloScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 1.05],
  });

  return (
    <View style={styles.root}>
      <View style={styles.glowTop} />
      <View style={styles.glowBottom} />

      <View style={styles.center}>
        <View style={styles.mascotWrap}>
          <Animated.View
            style={[
              styles.halo,
              { opacity: haloOpacity, transform: [{ scale: haloScale }] },
            ]}
          />
          <Animated.View
            style={{
              transform: [{ translateY: mascotY }, { scale: mascotScale }],
            }}
          >
            <Pressable
              onPress={() =>
                setMascotIndex((value) => (value + 1) % MASCOTS.length)
              }
              accessibilityLabel="换一个宠物动作"
            >
              <Image
                source={MASCOTS[mascotIndex]}
                style={styles.mascot}
                contentFit="contain"
                autoplay
                transition={180}
              />
            </Pressable>
          </Animated.View>
        </View>

        <Image source={LOGO} style={styles.logo} contentFit="contain" />
        <Text style={styles.tagline}>你的 AI 总管</Text>

        <View style={styles.dots}>
          <Animated.View style={[styles.dot, { opacity: dot1 }]} />
          <Animated.View style={[styles.dot, { opacity: dot2 }]} />
          <Animated.View style={[styles.dot, { opacity: dot3 }]} />
        </View>
      </View>

      <Text style={styles.footer}>OctopOS</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.launch,
    alignItems: "center",
    justifyContent: "center",
  },
  glowTop: {
    position: "absolute",
    top: -120,
    right: -100,
    width: 340,
    height: 340,
    borderRadius: 170,
    backgroundColor: color.tealBright,
    opacity: 0.1,
  },
  glowBottom: {
    position: "absolute",
    bottom: -130,
    left: -110,
    width: 320,
    height: 320,
    borderRadius: 160,
    backgroundColor: "#F2B872",
    opacity: 0.08,
  },
  center: { alignItems: "center" },
  mascotWrap: {
    width: 152,
    height: 152,
    alignItems: "center",
    justifyContent: "center",
  },
  halo: {
    position: "absolute",
    width: 138,
    height: 138,
    borderRadius: 69,
    borderWidth: 1,
    borderColor: "rgba(13,148,136,0.28)",
  },
  mascot: { width: 132, height: 132 },
  logo: { width: 144, height: 48, marginTop: 2 },
  tagline: {
    marginTop: 4,
    color: color.muted,
    fontSize: 13,
    letterSpacing: 1.5,
  },
  dots: { flexDirection: "row", gap: 8, marginTop: 18 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: color.teal,
  },
  footer: {
    position: "absolute",
    bottom: 42,
    color: color.faint,
    fontSize: 11,
    letterSpacing: 5,
  },
});
