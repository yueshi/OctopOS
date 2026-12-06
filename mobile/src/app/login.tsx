import { useEffect, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentsApi } from "../core/api/agents";
import { HttpClient } from "../core/api/http";
import { normalizeBaseUrl } from "../core/api/urls";
import { findServer, type SavedAccount, type SavedServer } from "../core/servers";
import {
  loginErrorMessage,
  useAuth,
  type LoginOutcome,
} from "../features/auth";
import { forgetServer, loadServers } from "../features/server-store";
import { color, radius } from "../theme";

const LOGO = require("../../assets/logo-horizontal-dark.png");
const DEFAULT_SERVER = "https://zgj.7zhilu.com";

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
    switchAccount,
  } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{
    add?: string;
    server?: string;
    username?: string;
  }>();
  // `?add=1` adds an account while already signed in: no redirect, and the
  // success path returns to the previous screen instead of the tab root.
  const addMode = params.add === "1";

  const [mode, setMode] = useState<Mode>("login");
  const [server, setServer] = useState(DEFAULT_SERVER);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedServers, setSavedServers] = useState<SavedServer[]>([]);
  const passwordRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadServers().then((rows) => {
      if (!cancelled) {
        setSavedServers(rows);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // An explicit ?server= parameter wins over a previous session, which wins
  // over the saved list, which wins over the built-in default.
  useEffect(() => {
    if (params.server) {
      setServer(params.server);
      return;
    }
    if (baseUrl) {
      setServer(baseUrl);
      return;
    }
    if (savedServers.length > 0) {
      setServer(savedServers[0].url);
    }
  }, [params.server, baseUrl, savedServers]);

  useEffect(() => {
    if (params.username) {
      setUsername(params.username);
    }
  }, [params.username]);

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
  if (user && !addMode) {
    return <Redirect href="/(tabs)/chat" />;
  }

  const savedServer = (() => {
    try {
      return findServer(savedServers, normalizeBaseUrl(server));
    } catch {
      return undefined;
    }
  })();

  const finish = () => {
    if (addMode && router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/(tabs)/chat");
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/chat");
    }
  };

  /**
   * Land new sessions on the conversation home; a brand-new account with no
   * experts gets the "ask your admin / create on the web" guidance instead of
   * an empty chat. Probe failures fall back to the chat home (never block).
   */
  const applyLanding = async (outcome: LoginOutcome) => {
    if (addMode) {
      finish();
      return;
    }
    let hasExperts = true;
    try {
      const probe = new HttpClient({
        baseUrl: outcome.baseUrl,
        getToken: async () => outcome.accessToken,
        onTokenRenewed: async () => undefined,
        onUnauthorized: () => undefined,
      });
      const agents = await new AgentsApi(probe).list("mine");
      hasExperts = agents.length > 0;
    } catch {
      // Unknown (old server / transient network) — the chat home is safe.
    }
    if (hasExperts) {
      router.replace("/(tabs)/chat");
      return;
    }
    router.replace("/(tabs)/discover");
    Alert.alert(
      "还没有可用的专家",
      "请联系管理员为你分配专家，或在 Web 端创建专家后再回来。",
    );
  };

  const switchTo = async (account: SavedAccount, url: string) => {
    setError(null);
    if (user && String(user.id) === account.userId && url === baseUrl) {
      finish();
      return;
    }
    setBusy(true);
    try {
      const result = await switchAccount(url, account.userId);
      if (result === "ok") {
        finish();
        return;
      }
      setMode("login");
      setUsername(account.username);
      setError(
        result === "expired"
          ? "登录态已过期，请重新输入密码"
          : "该账号需要重新登录",
      );
      passwordRef.current?.focus();
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemoveServer = (target: SavedServer) => {
    if (user && target.url === baseUrl) {
      Alert.alert("无法移除", "当前正在使用该服务器，请先切换到其他账号。");
      return;
    }
    Alert.alert("移除服务器", `将删除 ${target.url} 及其已保存账号。`, [
      { text: "取消", style: "cancel" },
      {
        text: "移除",
        style: "destructive",
        onPress: () => {
          void forgetServer(target.url)
            .then(setSavedServers)
            .catch(() => undefined);
        },
      },
    ]);
  };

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
        const outcome = await redeemInvite({
          baseUrl: server,
          code: inviteCode,
          username,
          password,
          displayName,
        });
        await applyLanding(outcome);
      } else {
        const outcome = await login({ baseUrl: server, username, password });
        await applyLanding(outcome);
      }
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      {addMode ? (
        <Pressable
          style={styles.backButton}
          onPress={goBack}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="返回"
        >
          <Ionicons name="chevron-back" size={26} color={color.ink} />
        </Pressable>
      ) : null}
      <KeyboardAvoidingView
        style={styles.flex}
        // Edge-to-edge Android no longer resizes for the IME.
        behavior="padding"
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          bounces={false}
        >
          <View style={styles.form}>
            <View style={styles.brand}>
              <Image
                source={LOGO}
                style={styles.brandLogo}
                resizeMode="contain"
              />
              <Text style={styles.subtitle}>你的 AI 总管</Text>
            </View>

            <View style={styles.modeRow}>
              <Pressable
                style={[styles.mode, mode === "login" && styles.modeActive]}
                onPress={() => {
                  setMode("login");
                  setError(null);
                }}
              >
                <Text
                  style={[
                    styles.modeText,
                    mode === "login" && styles.modeTextActive,
                  ]}
                >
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
                  style={[
                    styles.modeText,
                    mode === "invite" && styles.modeTextActive,
                  ]}
                >
                  我有邀请码
                </Text>
              </Pressable>
            </View>

            <View style={styles.card}>
              <Text style={[styles.label, styles.labelFirst]}>服务器地址</Text>
              <TextInput
                style={styles.input}
                value={server}
                onChangeText={setServer}
                placeholder={DEFAULT_SERVER}
                placeholderTextColor={color.faint}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                editable={!busy}
              />

              {savedServers.length > 0 ? (
                <View style={styles.chips}>
                  {savedServers.map((item) => {
                    const active = savedServer?.url === item.url;
                    return (
                      <Pressable
                        key={item.url}
                        disabled={busy}
                        style={[styles.chip, active && styles.chipActive]}
                        onPress={() => {
                          setServer(item.url);
                          setError(null);
                        }}
                        onLongPress={() => confirmRemoveServer(item)}
                        delayLongPress={400}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            active && styles.chipTextActive,
                          ]}
                          numberOfLines={1}
                        >
                          {item.label || item.url.replace(/^https?:\/\//, "")}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {mode === "login" &&
              savedServer &&
              savedServer.accounts.length > 0 ? (
                <View style={styles.chips}>
                  {savedServer.accounts.map((account) => {
                    const current =
                      !!user &&
                      String(user.id) === account.userId &&
                      savedServer.url === baseUrl;
                    return (
                      <Pressable
                        key={account.userId}
                        disabled={busy}
                        style={[styles.chip, current && styles.chipActive]}
                        onPress={() => void switchTo(account, savedServer.url)}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            current && styles.chipTextActive,
                          ]}
                          numberOfLines={1}
                        >
                          {current ? "✓ " : ""}
                          {account.displayName || account.username}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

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
              <View style={styles.passwordRow}>
                <TextInput
                  ref={passwordRef}
                  style={styles.passwordInput}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="密码"
                  placeholderTextColor={color.faint}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  returnKeyType="go"
                  onSubmitEditing={() => void submit()}
                />
                <Pressable
                  style={styles.eye}
                  onPress={() => setShowPassword((value) => !value)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? "隐藏密码" : "显示密码"}
                >
                  <Ionicons
                    name={showPassword ? "eye-off-outline" : "eye-outline"}
                    size={20}
                    color={color.muted}
                  />
                </Pressable>
              </View>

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
            </View>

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
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.launch },
  backButton: {
    position: "absolute",
    top: 8,
    left: 12,
    zIndex: 2,
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  chip: {
    maxWidth: "100%",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.chip,
    backgroundColor: color.surfaceMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  chipActive: { backgroundColor: color.tealSoft, borderColor: color.teal },
  chipText: { fontSize: 12, color: color.textSecondary },
  chipTextActive: { color: color.teal, fontWeight: "600" },
  flex: { flex: 1 },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.launch,
  },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
    paddingVertical: 32,
  },
  form: { width: "100%", maxWidth: 420 },
  brand: { alignItems: "center", marginBottom: 24 },
  brandLogo: { width: 200, height: 64 },
  subtitle: {
    marginTop: 6,
    fontSize: 13,
    color: color.muted,
    letterSpacing: 1,
  },
  modeRow: {
    flexDirection: "row",
    marginBottom: 16,
    backgroundColor: color.surfaceMuted,
    borderRadius: radius.control + 2,
    padding: 4,
  },
  mode: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: radius.control,
    alignItems: "center",
  },
  modeActive: { backgroundColor: color.surface },
  modeText: { fontSize: 15, color: color.muted },
  modeTextActive: { color: color.ink, fontWeight: "600" },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: 16,
  },
  label: {
    marginTop: 14,
    marginBottom: 6,
    fontSize: 13,
    color: color.textSecondary,
  },
  labelFirst: { marginTop: 0 },
  input: {
    borderRadius: radius.control,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: color.ink,
    backgroundColor: color.surfaceMuted,
  },
  passwordRow: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
  },
  passwordInput: {
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: color.ink,
  },
  eye: {
    alignSelf: "stretch",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  error: {
    marginTop: 14,
    color: color.danger,
    fontSize: 14,
    textAlign: "center",
  },
  submit: {
    marginTop: 20,
    height: 50,
    borderRadius: radius.control,
    backgroundColor: color.teal,
    alignItems: "center",
    justifyContent: "center",
  },
  submitDisabled: { opacity: 0.6 },
  submitText: { color: color.white, fontSize: 16, fontWeight: "600" },
});
