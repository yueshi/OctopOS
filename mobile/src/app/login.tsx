import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Redirect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { loginErrorMessage, useAuth } from "../features/auth";
import { color, radius } from "../theme";

const LOGO = require("../../assets/logo-horizontal-dark.png");

type Mode = "login" | "invite";

export default function LoginScreen() {
  const {
    ready,
    user,
    baseUrl,
    login,
    redeemInvite,
    sessionExpired,
    clearSessionExpired,
  } = useAuth();
  const router = useRouter();

  const [mode, setMode] = useState<Mode>("login");
  const [server, setServer] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!server && baseUrl) {
      setServer(baseUrl);
    }
  }, [baseUrl, server]);

  useEffect(() => {
    if (sessionExpired) {
      setError("登录已过期，请重新登录");
      clearSessionExpired();
    }
  }, [sessionExpired, clearSessionExpired]);

  if (!ready) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={color.teal} />
      </View>
    );
  }
  if (user) {
    return <Redirect href="/(tabs)/experts" />;
  }

  const submit = async () => {
    setError(null);
    if (!server.trim()) {
      setError("请填写服务器地址");
      return;
    }
    if (!username.trim() || !password) {
      setError("请填写用户名和密码");
      return;
    }
    if (mode === "invite" && !inviteCode.trim()) {
      setError("请填写邀请码");
      return;
    }

    setBusy(true);
    try {
      if (mode === "invite") {
        await redeemInvite({
          baseUrl: server,
          code: inviteCode,
          username,
          password,
          displayName,
        });
      } else {
        await login({ baseUrl: server, username, password });
      }
      router.replace("/(tabs)/experts");
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={styles.flex}
        // Edge-to-edge Android no longer resizes for the IME.
        behavior="padding"
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <Image source={LOGO} style={styles.brandLogo} resizeMode="contain" />
          <Text style={styles.subtitle}>你的 AI 总管</Text>

          <View style={styles.modeRow}>
            <Pressable
              style={[styles.mode, mode === "login" && styles.modeActive]}
              onPress={() => {
                setMode("login");
                setError(null);
              }}
            >
              <Text style={[styles.modeText, mode === "login" && styles.modeTextActive]}>
                登录
              </Text>
            </Pressable>
            <Pressable
              style={[styles.mode, mode === "invite" && styles.modeActive]}
              onPress={() => {
                setMode("invite");
                setError(null);
              }}
            >
              <Text
                style={[styles.modeText, mode === "invite" && styles.modeTextActive]}
              >
                我有邀请码
              </Text>
            </Pressable>
          </View>

          <Text style={styles.label}>服务器地址</Text>
          <TextInput
            style={styles.input}
            value={server}
            onChangeText={setServer}
            placeholder="https://octop.example.com"
            placeholderTextColor={color.faint}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
          />

          {mode === "invite" ? (
            <>
              <Text style={styles.label}>邀请码</Text>
              <TextInput
                style={styles.input}
                value={inviteCode}
                onChangeText={setInviteCode}
                placeholder="粘贴管理员发来的邀请码"
                placeholderTextColor={color.faint}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
              />
            </>
          ) : null}

          <Text style={styles.label}>用户名</Text>
          <TextInput
            style={styles.input}
            value={username}
            onChangeText={setUsername}
            placeholder="用户名"
            placeholderTextColor={color.faint}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
          />

          <Text style={styles.label}>密码</Text>
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder="密码"
            placeholderTextColor={color.faint}
            secureTextEntry
            autoCapitalize="none"
            editable={!busy}
          />

          {mode === "invite" ? (
            <>
              <Text style={styles.label}>显示名（可选）</Text>
              <TextInput
                style={styles.input}
                value={displayName}
                onChangeText={setDisplayName}
                placeholder="同事看到的名字"
                placeholderTextColor={color.faint}
                editable={!busy}
              />
            </>
          ) : null}

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Pressable
            style={[styles.submit, busy && styles.submitDisabled]}
            onPress={submit}
            disabled={busy}
          >
            {busy ? (
              <ActivityIndicator color={color.white} />
            ) : (
              <Text style={styles.submitText}>
                {mode === "invite" ? "注册并登录" : "登录"}
              </Text>
            )}
          </Pressable>

          <Text style={styles.footnote}>
            登录 / 邀请码注册 · 服务器地址在正式版固定为统一入口
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.launch },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  content: { padding: 24, paddingTop: 44 },
  brandLogo: { width: 232, height: 76, marginBottom: 2 },
  subtitle: {
    marginTop: 2,
    fontSize: 13,
    color: color.muted,
    letterSpacing: 0.5,
  },
  modeRow: {
    flexDirection: "row",
    marginTop: 28,
    marginBottom: 20,
    backgroundColor: color.surfaceMuted,
    borderRadius: radius.control + 2,
    padding: 4,
  },
  mode: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: radius.control,
    alignItems: "center",
  },
  modeActive: { backgroundColor: color.surface },
  modeText: { fontSize: 15, color: color.muted },
  modeTextActive: { color: color.ink, fontWeight: "600" },
  label: { marginTop: 14, marginBottom: 6, fontSize: 13, color: color.textSecondary },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    borderRadius: radius.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: color.ink,
    backgroundColor: color.surface,
  },
  error: { marginTop: 14, color: color.danger, fontSize: 14 },
  submit: {
    marginTop: 24,
    height: 48,
    borderRadius: radius.control,
    backgroundColor: color.teal,
    alignItems: "center",
    justifyContent: "center",
  },
  submitDisabled: { opacity: 0.6 },
  submitText: { color: color.white, fontSize: 16, fontWeight: "600" },
  footnote: { marginTop: 18, fontSize: 12, color: color.muted, lineHeight: 18 },
});
