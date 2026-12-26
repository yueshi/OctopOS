import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";

import { color } from "../theme";

const MASCOT = require("../../assets/mascot-peek.webp");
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

/**
 * Quiet launch screen: a soft intro (fade + rise + scale) over the looping
 * mascot, the horizontal logo, the tagline and a three-dot loader. The
 * native splash crossfades into this via SplashScreen.setOptions; the auth
 * gate owns the exit and its duration.
 */
export function BrandSplash() {
  const intro = useRef(new Animated.Value(0)).current;
  const dot1 = useRef(new Animated.Value(0.25)).current;
  const dot2 = useRef(new Animated.Value(0.25)).current;
  const dot3 = useRef(new Animated.Value(0.25)).current;

  useEffect(() => {
    const entrance = Animated.timing(intro, {
      toValue: 1,
      duration: 420,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    entrance.start();
    return () => entrance.stop();
  }, [intro]);

  useEffect(() => {
    const dotsLoop = Animated.loop(
      Animated.stagger(150, [
        dotSequence(dot1),
        dotSequence(dot2),
        dotSequence(dot3),
      ]),
    );
    dotsLoop.start();
    return () => dotsLoop.stop();
  }, [dot1, dot2, dot3]);

  return (
    <View style={styles.root}>
      <Animated.View
        style={[
          styles.center,
          {
            opacity: intro,
            transform: [
              {
                translateY: intro.interpolate({
                  inputRange: [0, 1],
                  outputRange: [10, 0],
                }),
              },
              {
                scale: intro.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.96, 1],
                }),
              },
            ],
          },
        ]}
      >
        <View style={styles.mascotWrap}>
          <Image
            source={MASCOT}
            style={styles.mascot}
            contentFit="contain"
            autoplay
          />
        </View>

        <Image source={LOGO} style={styles.logo} contentFit="contain" />
        <Text style={styles.tagline}>你的 AI 总管</Text>

        <View style={styles.dots}>
          <Animated.View style={[styles.dot, { opacity: dot1 }]} />
          <Animated.View style={[styles.dot, { opacity: dot2 }]} />
          <Animated.View style={[styles.dot, { opacity: dot3 }]} />
        </View>
      </Animated.View>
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
  center: { alignItems: "center" },
  mascotWrap: {
    width: 152,
    height: 152,
    alignItems: "center",
    justifyContent: "center",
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
});
