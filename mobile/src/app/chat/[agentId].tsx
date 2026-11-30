import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import Markdown from "react-native-markdown-display";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentsApi } from "../../core/api/agents";
import {
  historyAttachments,
  processCountsFromHistory,
  readableText,
  ThreadsApi,
} from "../../core/api/threads";
import type { AgentSummary, ServerFrame } from "../../core/api/types";
import { ChatSocket, type ChatConnectionStatus } from "../../core/chat/chat-socket";
import { emptyProcessCounts } from "../../core/chat/process-counts";
import { stepsFromHistory } from "../../core/chat/process-steps";
import {
  stringifyToolOutput,
  timelineFromContent,
} from "../../core/chat/timeline";
import {
  initialChatTurnState,
  reduceChatTurn,
  type ChatTurn,
} from "../../core/chat/turn-reducer";
import type { HttpClient } from "../../core/api/http";
import { AgentAvatar } from "../../components/AgentAvatar";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { AppIcon } from "../../miniapp/AppIcon";
import { listThreadApps } from "../../miniapp/api";
import { parseAppCard } from "../../miniapp/appCard";
import { ChatAppCard } from "../../miniapp/ChatAppCard";
import { MiniAppOverlay } from "../../miniapp/MiniAppOverlay";
import type { AppSummary, MiniAppLaunch } from "../../miniapp/types";
import { color, radius } from "../../theme";
import { balanceStreamingMarkdown } from "../../utils/streaming-markdown";

const STATUS_TEXT: Record<ChatConnectionStatus, string> = {
  idle: "待连接",
  connecting: "连接中…",
  open: "已连接",
  reconnecting: "重连中…",
  closed: "连接已断开",
  unauthorized: "登录已失效",
};

/** Pull-down panel height for the in-conversation MiniApps. */
const MINI_PANEL_HEIGHT = 108;

/** One-line-ish excerpt for the collapsed state, so a collapsed block still
 *  says what happened instead of being a bare icon row. */
function excerpt(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function Collapsible({
  icon,
  title,
  preview,
  live,
  children,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  preview?: string;
  live: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(live);
  return (
    <View style={styles.timelineBlock}>
      <Pressable
        style={styles.timelineHeader}
        onPress={() => setOpen((value) => !value)}
      >
        <Ionicons name={icon} size={14} color={color.muted} />
        <Text style={styles.timelineTitle} numberOfLines={1}>
          {title}
        </Text>
        <Ionicons
          name={open ? "chevron-up" : "chevron-down"}
          size={14}
          color={color.faint}
        />
      </Pressable>
      {!open && preview ? (
        <Text style={styles.timelinePreview} numberOfLines={2}>
          {preview}
        </Text>
      ) : null}
      {open ? <View style={styles.timelineBody}>{children}</View> : null}
    </View>
  );
}

const TurnRow = memo(function TurnRow({
  turn,
  live = false,
  httpClient,
  scopeKey,
  onOpenApp,
}: {
  turn: ChatTurn;
  live?: boolean;
  httpClient: HttpClient;
  scopeKey: string;
  onOpenApp: (app: MiniAppLaunch) => void;
}) {
  if (turn.kind === "user") {
    return (
      <View style={[styles.bubble, styles.userBubble]}>
        <Text style={styles.userText}>{turn.text}</Text>
      </View>
    );
  }
  if (turn.kind === "assistant") {
    const timeline =
      turn.timeline ??
      (turn.text ? [{ kind: "text" as const, text: turn.text }] : []);
    return (
      <View style={[styles.bubble, styles.assistantBubble]}>
        {timeline.length === 0 ? (
          <Markdown style={markdownStyles}>…</Markdown>
        ) : (
          timeline.map((item, index) => {
            if (item.kind === "thinking") {
              return (
                <Collapsible
                  key={`thinking-${index}`}
                  icon="sparkles-outline"
                  title={`思考过程 · ${item.text.trim().length} 字`}
                  preview={excerpt(item.text)}
                  live={live}
                >
                  <Text style={styles.thinkingText} selectable>
                    {item.text}
                  </Text>
                </Collapsible>
              );
            }
            if (item.kind === "tool") {
              const appCard = item.result ? parseAppCard(item.result) : null;
              if (appCard) {
                return (
                  <ChatAppCard
                    key={`tool-${index}`}
                    card={appCard}
                    httpClient={httpClient}
                    scopeKey={scopeKey}
                    onOpen={onOpenApp}
                  />
                );
              }
              return (
                <Collapsible
                  key={`tool-${index}`}
                  icon="build-outline"
                  title={`工具 · ${item.name}`}
                  preview={
                    item.result && item.result.trim()
                      ? excerpt(item.result)
                      : live
                        ? "运行中…"
                        : "已调用（无返回内容）"
                  }
                  live={live}
                >
                  <Text style={styles.toolText} selectable>
                    {item.result && item.result.trim()
                      ? item.result
                      : live
                        ? "运行中…"
                        : "已调用（无返回内容）"}
                  </Text>
                </Collapsible>
              );
            }
            return (
              <Markdown key={`text-${index}`} style={markdownStyles}>
                {balanceStreamingMarkdown(item.text || "…")}
              </Markdown>
            );
          })
        )}
      </View>
    );
  }
  if (turn.kind === "hitl") {
    return (
      <View style={[styles.bubble, styles.hitlBubble]}>
        <Text style={styles.hitlText}>需要确认：{turn.summary}</Text>
      </View>
    );
  }
  return (
    <View style={[styles.bubble, styles.errorBubble]}>
      <Text style={styles.errorText}>{turn.text}</Text>
    </View>
  );
});

export default function ChatScreen() {
  const {
    agentId,
    name,
    title,
    threadId: existingThreadId,
  } = useLocalSearchParams<{
    agentId: string;
    name?: string;
    title?: string;
    threadId?: string;
  }>();
  const router = useRouter();
  const {
    ready,
    baseUrl,
    token,
    user,
    httpClient,
    dropSession,
    sessionGeneration,
  } = useAuth();

  const [chat, dispatch] = useReducer(
    reduceChatTurn,
    undefined,
    initialChatTurnState,
  );
  const [status, setStatus] = useState<ChatConnectionStatus>("idle");
  const [starting, setStarting] = useState(true);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sessionApps, setSessionApps] = useState<AppSummary[]>([]);
  const [agent, setAgent] = useState<AgentSummary | null>(null);
  const [launch, setLaunch] = useState<MiniAppLaunch | null>(null);
  const scopeKey = String(user?.id ?? "anon");

  const socketRef = useRef<ChatSocket | null>(null);
  const threadIdRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(token);
  const bufferRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<ChatTurn>>(null);

  // Pull-down MiniApp panel (WeChat-style): only pulls open when the list is
  // at the top, and only on a vertical downward gesture.
  const miniPanel = useRef(new Animated.Value(0)).current;
  const miniPanelOpenRef = useRef(false);
  const miniPanelValueRef = useRef(0);
  const miniPanelStartRef = useRef(0);
  const listAtTopRef = useRef(true);
  const hasSessionAppsRef = useRef(false);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    const id = miniPanel.addListener(({ value }) => {
      miniPanelValueRef.current = value;
    });
    return () => miniPanel.removeListener(id);
  }, [miniPanel]);

  const animateMiniPanel = useCallback(
    (open: boolean) => {
      miniPanelOpenRef.current = open;
      Animated.timing(miniPanel, {
        toValue: open ? MINI_PANEL_HEIGHT : 0,
        duration: 180,
        useNativeDriver: false,
      }).start();
    },
    [miniPanel],
  );

  useEffect(() => {
    hasSessionAppsRef.current = sessionApps.length > 0;
    if (sessionApps.length === 0 && miniPanelOpenRef.current) {
      animateMiniPanel(false);
    }
  }, [animateMiniPanel, sessionApps.length]);

  const miniPanelResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_event, gesture) => {
          if (!hasSessionAppsRef.current) {
            return false;
          }
          if (Math.abs(gesture.dy) <= Math.abs(gesture.dx) * 1.5) {
            return false;
          }
          if (gesture.dy > 2 && listAtTopRef.current) {
            return true;
          }
          return gesture.dy < -2 && miniPanelOpenRef.current;
        },
        onPanResponderGrant: () => {
          miniPanel.stopAnimation();
          miniPanelStartRef.current = miniPanelValueRef.current;
        },
        onPanResponderMove: (_event, gesture) => {
          const next = Math.max(
            0,
            Math.min(MINI_PANEL_HEIGHT, miniPanelStartRef.current + gesture.dy),
          );
          miniPanelValueRef.current = next;
          miniPanel.setValue(next);
        },
        onPanResponderRelease: (_event, gesture) => {
          const open =
            miniPanelValueRef.current > 28 || gesture.vy > 0.35;
          animateMiniPanel(open);
        },
        onPanResponderTerminate: () => {
          animateMiniPanel(miniPanelValueRef.current > MINI_PANEL_HEIGHT * 0.5);
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [animateMiniPanel, miniPanel],
  );

  const openSessionApp = useCallback(
    (app: MiniAppLaunch) => {
      // Stay in the conversation: the overlay covers the chat without
      // unmounting it, so scroll position and the draft survive the visit.
      Keyboard.dismiss();
      animateMiniPanel(false);
      setLaunch(app);
    },
    [animateMiniPanel],
  );

  // Header identity: small expert avatar + name under the thread summary.
  useEffect(() => {
    if (!agentId || !user) {
      return;
    }
    let cancelled = false;
    void new AgentsApi(httpClient)
      .get(agentId)
      .then((detail) => {
        if (!cancelled) {
          setAgent(detail);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [agentId, httpClient, user]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const delta = bufferRef.current;
    bufferRef.current = "";
    if (delta) {
      dispatch({ type: "flushTokens", delta });
    }
  }, []);

  const loadSessionApps = useCallback(
    async (threadId: string | null) => {
      if (!threadId || !agentId) {
        return;
      }
      try {
        const apps = await listThreadApps(httpClient, agentId, threadId);
        console.log("[chat] in-thread apps", apps.length);
        setSessionApps(apps);
      } catch (err) {
        console.log("[chat] in-thread apps failed", err);
      }
    },
    [agentId, httpClient],
  );

  const handleFrame = useCallback(
    (frame: ServerFrame) => {
      if (frame.type === "token") {
        if (typeof frame.content !== "string") {
          return;
        }
        bufferRef.current += frame.content;
        if (timerRef.current === null) {
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            flush();
          }, 80);
        }
        return;
      }
      flush();
      console.log("[chat] frame", frame.type);
      dispatch({
        type: "frame",
        frame,
        defaults: { hitlTitle: "需要确认", sendFailed: "请求失败" },
      });
      if (
        frame.type === "done" ||
        frame.type === "turn.ended" ||
        frame.type === "error"
      ) {
        void loadSessionApps(threadIdRef.current);
      }
    },
    [flush, loadSessionApps],
  );

  useEffect(() => {
    if (!baseUrl || !token || !user || !agentId) {
      return;
    }
    let disposed = false;
    setStarting(true);
    setError(null);
    setSessionApps([]);
    threadIdRef.current = null;

    const socket = new ChatSocket({
      baseUrl,
      path: `/api/agents/${agentId}/chat/ws`,
      tokenFactory: async () => tokenRef.current,
      onFrame: (frame) => {
        if (!disposed) {
          handleFrame(frame);
        }
      },
      onStatus: (next) => {
        if (disposed) {
          return;
        }
        console.log("[chat] status", next);
        setStatus(next);
        if (next === "unauthorized") {
          dropSession();
          router.replace("/login");
        }
      },
    });
    socketRef.current = socket;

    void (async () => {
      try {
        const threads = new ThreadsApi(httpClient);
        if (existingThreadId) {
          console.log("[chat] open thread", existingThreadId);
          threadIdRef.current = existingThreadId;
          dispatch({ type: "threadReady", threadId: existingThreadId });
          socket.subscribe(existingThreadId);
          // History is independent from the socket handshake: a slow WS must
          // not blank the transcript.
          void socket.connect().catch(() => undefined);
          try {
            const page = await threads.history(agentId, existingThreadId, {
              limit: 50,
            });
            if (!disposed) {
              const replay: ChatTurn[] = [];
              const toolResults = new Map<string, string>();
              for (const message of page.messages) {
                for (const block of message.content) {
                  if (block.type === "tool_result") {
                    toolResults.set(block.id, stringifyToolOutput(block.output));
                  }
                }
              }
              for (const message of page.messages) {
                if (message.role !== "user" && message.role !== "assistant") {
                  continue;
                }
                const text = readableText(message.content);
                const attachments =
                  message.role === "user"
                    ? historyAttachments(agentId, message)
                    : undefined;
                const timeline =
                  message.role === "assistant"
                    ? timelineFromContent(message.content).map((item) =>
                        item.kind === "tool" && item.id && toolResults.has(item.id)
                          ? { ...item, result: toolResults.get(item.id) }
                          : item,
                      )
                    : undefined;
                const hasTimeline = (timeline ?? []).some(
                  (item) => item.kind !== "text" || item.text.trim(),
                );
                if (
                  !text &&
                  (!attachments || attachments.length === 0) &&
                  !hasTimeline
                ) {
                  continue;
                }
                const id = `hist-${replay.length}`;
                if (message.status === "error") {
                  replay.push({
                    kind: "error",
                    id,
                    text: text || (attachments?.[0]?.filename ?? ""),
                  });
                } else if (message.role === "user") {
                  replay.push({ kind: "user", id, text, attachments });
                } else {
                  replay.push({
                    kind: "assistant",
                    id,
                    text,
                    timeline: timeline && timeline.length > 0 ? timeline : undefined,
                  });
                }
              }
              const counts = processCountsFromHistory(page.messages);
              dispatch({
                type: "historyLoaded",
                threadId: existingThreadId,
                turns: replay,
                hitl: null,
                process: {
                  ...emptyProcessCounts(),
                  tools: counts.tools,
                  thinking: counts.thinking,
                },
                trace: stepsFromHistory(page.messages),
              });
              setStarting(false);
            }
          } catch (err) {
            if (!disposed) {
              setError(loginErrorMessage(err));
              setStarting(false);
            }
          }
          void threads.markRead(agentId, existingThreadId).catch(() => undefined);
          void loadSessionApps(existingThreadId);
          return;
        }

        const created = await threads.create(agentId);
        if (disposed) {
          return;
        }
        console.log("[chat] thread", created.thread_id);
        threadIdRef.current = created.thread_id;
        dispatch({ type: "threadReady", threadId: created.thread_id });
        void loadSessionApps(created.thread_id);
        // subscribe() remembers the id and replays it on every reconnect.
        socket.subscribe(created.thread_id);
        await socket.connect();
        if (!disposed) {
          setStarting(false);
        }
      } catch (err) {
        if (!disposed) {
          setError(loginErrorMessage(err));
          setStarting(false);
        }
      }
    })();

    return () => {
      disposed = true;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      bufferRef.current = "";
      threadIdRef.current = null;
      socket.close();
      socketRef.current = null;
    };
  }, [
    agentId,
    baseUrl,
    token,
    user,
    httpClient,
    sessionGeneration,
    handleFrame,
    loadSessionApps,
    existingThreadId,
    dropSession,
    router,
  ]);

  const canSend =
    status === "open" &&
    !starting &&
    !chat.busy &&
    chat.threadId !== null &&
    draft.trim().length > 0;

  const send = () => {
    const text = draft.trim();
    if (!text || !chat.threadId || chat.busy) {
      return;
    }
    console.log("[chat] send", text.length);
    dispatch({ type: "userSend", text });
    setDraft("");
    const ok = socketRef.current?.sendUserTurn({
      text,
      thread_id: chat.threadId,
    });
    if (!ok) {
      dispatch({
        type: "sendFailed",
        message: "连接未就绪，请稍后重试",
        retryText: text,
      });
    }
  };

  const stop = () => {
    if (!chat.threadId) {
      return;
    }
    dispatch({ type: "stopRequested" });
    socketRef.current?.cancel(chat.threadId);
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/experts");
    }
  };

  if (ready && !user) {
    return <Redirect href="/login" />;
  }
  if (!agentId) {
    return (
      <SafeAreaView style={styles.safe}>
        <Text style={styles.banner}>缺少 agentId</Text>
      </SafeAreaView>
    );
  }

  return (
    <>
      <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header} {...miniPanelResponder.panHandlers}>
        <View style={styles.headerSide}>
          <Pressable onPress={goBack} hitSlop={12} style={styles.backButton}>
            <Ionicons name="chevron-back" size={26} color={color.ink} />
          </Pressable>
        </View>
        <View style={styles.headerBody}>
          <Text style={styles.title} numberOfLines={1}>
            {title?.trim() || (existingThreadId ? "未命名对话" : "新对话")}
          </Text>
          <View style={styles.headerMeta}>
            {agent ? <AgentAvatar agent={agent} size={16} cornerRadius={5} /> : null}
            <Text style={styles.headerMetaText} numberOfLines={1}>
              {agent?.name || name || "专家"}
              {status === "open" ? "" : ` · ${STATUS_TEXT[status]}`}
            </Text>
          </View>
        </View>
        <View style={[styles.headerSide, styles.headerSideRight]}>
          {sessionApps.length > 0 ? (
            <Pressable
              onPress={() => animateMiniPanel(!miniPanelOpenRef.current)}
              hitSlop={8}
              style={styles.sessionAppsButton}
              accessibilityLabel={`会话中的小程序 ${sessionApps.length}`}
            >
              <Ionicons name="grid-outline" size={16} color={color.ink} />
              <Text style={styles.sessionAppsCount}>
                {sessionApps.length}
              </Text>
            </Pressable>
          ) : null}
          {chat.busy ? (
            <Pressable onPress={stop} style={styles.stop}>
              <Text style={styles.stopText}>停止</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {error ? <Text style={styles.banner}>{error}</Text> : null}

      <KeyboardAvoidingView
        style={styles.flex}
        // Android 16 forces edge-to-edge, where adjustResize no longer
        // shrinks the window; the view must offset the keyboard itself.
        behavior="padding"
      >
        <View style={styles.flex} {...miniPanelResponder.panHandlers}>
          <FlatList
            ref={listRef}
            style={styles.flex}
            data={chat.turns}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            onContentSizeChange={() =>
              listRef.current?.scrollToEnd({ animated: true })
            }
            onScroll={(event) => {
              listAtTopRef.current = event.nativeEvent.contentOffset.y <= 12;
            }}
            scrollEventThrottle={16}
            renderItem={({ item, index }) => (
              <TurnRow
                turn={item}
                live={chat.streaming && index === chat.turns.length - 1}
                httpClient={httpClient}
                scopeKey={scopeKey}
                onOpenApp={openSessionApp}
              />
            )}
            ListEmptyComponent={
              <View style={styles.empty}>
                {starting ? (
                  <ActivityIndicator color={color.teal} />
                ) : (
                  <Text style={styles.emptyText}>说点什么开始吧</Text>
                )}
              </View>
            }
          />

          {sessionApps.length > 0 ? (
            <Animated.View style={[styles.miniPanel, { height: miniPanel }]}>
              <View style={styles.miniPanelInner}>
                <View style={styles.miniPanelHeader}>
                  <Text style={styles.miniPanelTitle}>会话中的小程序</Text>
                  <Pressable
                    onPress={() => animateMiniPanel(false)}
                    hitSlop={8}
                    accessibilityLabel="收起会话小程序"
                  >
                    <Ionicons name="chevron-up" size={16} color={color.faint} />
                  </Pressable>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.miniPanelRow}
                >
                  {sessionApps.map((app) => (
                    <Pressable
                      key={app.app_id}
                      style={styles.miniPanelItem}
                      onPress={() => openSessionApp(app)}
                    >
                      <AppIcon
                        app={app}
                        httpClient={httpClient}
                        scopeKey={String(user?.id ?? "anon")}
                        size={44}
                      />
                      <Text style={styles.miniPanelName} numberOfLines={1}>
                        {app.name}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            </Animated.View>
          ) : null}
        </View>

        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="发消息…"
            placeholderTextColor={color.faint}
            multiline
            editable={!chat.busy}
          />
          <Pressable
            style={[styles.send, !canSend && styles.sendDisabled]}
            onPress={send}
            disabled={!canSend}
          >
            <Text style={styles.sendText}>发送</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      </SafeAreaView>
      <MiniAppOverlay launch={launch} onClose={() => setLaunch(null)} />
    </>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.canvas },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 8,
    backgroundColor: color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  headerSide: {
    width: 64,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  headerSideRight: {
    alignItems: "flex-end",
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 6,
    width: "auto",
    minWidth: 64,
  },
  sessionAppsButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 30,
    paddingHorizontal: 9,
    borderRadius: radius.chip,
    backgroundColor: color.surfaceMuted,
  },
  sessionAppsCount: {
    fontSize: 12,
    fontWeight: "600",
    color: color.inkSecondary,
  },
  backButton: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  headerBody: { flex: 1, alignItems: "center", minWidth: 0 },
  title: {
    fontSize: 17,
    fontWeight: "600",
    color: color.ink,
    textAlign: "center",
  },
  headerMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 3,
  },
  headerMetaText: {
    flexShrink: 1,
    fontSize: 11,
    color: color.muted,
    textAlign: "center",
  },
  stop: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.control,
    backgroundColor: color.dangerSoft,
  },
  stopText: { color: color.danger, fontSize: 13 },
  banner: {
    margin: 12,
    padding: 10,
    borderRadius: radius.control,
    backgroundColor: color.dangerSoft,
    color: color.danger,
    fontSize: 13,
  },
  timelineBlock: {
    backgroundColor: color.surfaceMuted,
    borderRadius: radius.control,
    marginVertical: 4,
    overflow: "hidden",
  },
  timelineHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  timelineTitle: {
    // flexBasis auto: the bubble is content-sized, so basis 0 would collapse
    // the title to zero width and leave only the icon visible when folded.
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    fontSize: 12,
    fontWeight: "500",
    color: color.textSecondary,
  },
  timelinePreview: {
    paddingHorizontal: 10,
    paddingBottom: 8,
    marginTop: -2,
    fontSize: 11.5,
    lineHeight: 16,
    color: color.muted,
  },
  timelineBody: { paddingHorizontal: 10, paddingBottom: 9 },
  thinkingText: { fontSize: 12, color: color.inkSecondary, lineHeight: 18 },
  toolText: {
    fontSize: 11,
    color: color.inkSecondary,
    lineHeight: 16,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  list: { padding: 16, paddingBottom: 8 },
  empty: { paddingTop: 80, alignItems: "center" },
  emptyText: { color: color.muted },
  bubble: {
    maxWidth: "86%",
    borderRadius: radius.row,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 10,
  },
  userBubble: { alignSelf: "flex-end", backgroundColor: color.teal },
  userText: { color: color.white, fontSize: 15, lineHeight: 21 },
  assistantBubble: {
    alignSelf: "flex-start",
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  errorBubble: { alignSelf: "center", backgroundColor: color.dangerSoft },
  errorText: { color: color.danger, fontSize: 13 },
  hitlBubble: { alignSelf: "stretch", backgroundColor: color.warningSoft },
  hitlText: { color: color.warning, fontSize: 13 },
  miniPanel: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    overflow: "hidden",
    backgroundColor: color.surfaceMuted,
  },
  miniPanelInner: {
    height: MINI_PANEL_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
    paddingTop: 10,
    paddingBottom: 12,
  },
  miniPanelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  miniPanelTitle: { fontSize: 11, color: color.muted },
  miniPanelRow: { paddingHorizontal: 16, gap: 12 },
  miniPanelItem: { width: 60, alignItems: "center" },
  miniPanelName: {
    marginTop: 5,
    maxWidth: 60,
    fontSize: 10,
    color: color.textSecondary,
    textAlign: "center",
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    padding: 10,
    backgroundColor: color.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    borderRadius: 20,
    backgroundColor: color.surfaceMuted,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
    color: color.ink,
  },
  send: {
    marginLeft: 8,
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: color.teal,
    alignItems: "center",
    justifyContent: "center",
  },
  sendDisabled: { opacity: 0.4 },
  sendText: { color: color.white, fontSize: 14, fontWeight: "600" },
});

const MARKDOWN_FONT = Platform.OS === "ios" ? "Menlo" : "monospace";

const markdownStyles = StyleSheet.create({
  body: { color: color.ink, fontSize: 15, lineHeight: 22 },
  paragraph: { marginTop: 0, marginBottom: 8 },
  heading1: {
    color: color.ink,
    fontSize: 20,
    fontWeight: "700",
    marginTop: 4,
    marginBottom: 8,
  },
  heading2: {
    color: color.ink,
    fontSize: 18,
    fontWeight: "700",
    marginTop: 4,
    marginBottom: 6,
  },
  heading3: {
    color: color.ink,
    fontSize: 16,
    fontWeight: "600",
    marginTop: 4,
    marginBottom: 4,
  },
  strong: { fontWeight: "700" },
  em: { fontStyle: "italic" },
  link: { color: color.teal },
  blockquote: {
    backgroundColor: color.surfaceMuted,
    borderLeftWidth: 3,
    borderLeftColor: color.tealBright,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginVertical: 6,
  },
  code_inline: {
    backgroundColor: color.surfaceMuted,
    color: color.warning,
    paddingHorizontal: 4,
    borderRadius: 4,
    fontFamily: MARKDOWN_FONT,
    fontSize: 13,
  },
  code_block: {
    backgroundColor: color.surfaceMuted,
    borderColor: color.line,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 10,
    color: color.inkSecondary,
    fontFamily: MARKDOWN_FONT,
    fontSize: 12,
  },
  fence: {
    backgroundColor: color.surfaceMuted,
    borderColor: color.line,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 10,
    color: color.inkSecondary,
    fontFamily: MARKDOWN_FONT,
    fontSize: 12,
  },
  bullet_list: { marginVertical: 4 },
  ordered_list: { marginVertical: 4 },
  list_item: { marginBottom: 2 },
  hr: { backgroundColor: color.line, height: 1, marginVertical: 8 },
  table: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    borderRadius: 6,
    marginVertical: 6,
  },
  thead: { backgroundColor: color.surfaceMuted },
  th: {
    padding: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    fontWeight: "600",
  },
  tr: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.lineSoft },
  td: { padding: 6 },
});
