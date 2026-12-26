import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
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
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { File } from "expo-file-system";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import Markdown from "react-native-markdown-display";
import { SafeAreaView } from "react-native-safe-area-context";

import { AgentsApi } from "../../core/api/agents";
import {
  processCountsFromHistory,
  ThreadsApi,
} from "../../core/api/threads";
import {
  exceedsUploadLimit,
  mediaPreviewPath,
  toTurnAttachment,
  type PendingAttachment,
} from "../../core/api/attachments";
import {
  listThreadArtifacts,
  type AgentArtifact,
} from "../../core/api/artifacts";
import { SettingsApi } from "../../core/api/settings";
import { VoiceApi } from "../../core/api/voice";
import type { AgentSummary, ServerFrame, TurnAttachment } from "../../core/api/types";
import { ChatApi } from "../../core/api/chat";
import { dispatchDeviceTool } from "../../core/device-tools";
import { ChatSocket, type ChatConnectionStatus } from "../../core/chat/chat-socket";
import {
  HISTORY_PAGE_SIZE,
  turnsFromHistory,
} from "../../core/chat/history";
import {
  parseHitlRequest,
  type HitlDecision,
  type HitlPolicy,
} from "../../core/chat/hitl";
import { emptyProcessCounts } from "../../core/chat/process-counts";
import { stepsFromHistory } from "../../core/chat/process-steps";
import {
  lastAnswerIndex,
  type ChatTimelineItem,
} from "../../core/chat/timeline";
import {
  initialChatTurnState,
  reduceChatTurn,
  type HitlPending,
} from "../../core/chat/turn-reducer";
import type { HttpClient } from "../../core/api/http";
import { AgentAvatar } from "../../components/AgentAvatar";
import { ArtifactDrawer } from "../../components/chat/ArtifactDrawer";
import { AttachmentList } from "../../components/chat/AttachmentList";
import { AttachmentTray } from "../../components/chat/AttachmentTray";
import { EditedFilesCard } from "../../components/chat/EditedFilesCard";
import { HitlDock } from "../../components/chat/HitlDock";
import {
  pickDocuments,
  pickImages,
  uploadPickedAttachment,
  type PickedAttachment,
} from "../../features/attachments";
import { loginErrorMessage, useAuth } from "../../features/auth";
import { getDeviceTools } from "../../platform/device-tools";
import { AppIcon } from "../../miniapp/AppIcon";
import { listThreadApps } from "../../miniapp/api";
import { parseAppCard, type AppCardData } from "../../miniapp/appCard";
import { annotateAppCards, type PresentedTurn } from "../../miniapp/chatCards";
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

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

type ToolTimelineItem = Extract<ChatTimelineItem, { kind: "tool" }>;
type ThinkingTimelineItem = Extract<ChatTimelineItem, { kind: "thinking" }>;

/** One-line chip copy for a tool call (reference: “已读取文件 / 继续处理任务”). */
function toolChipMeta(item: ToolTimelineItem): {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
} {
  const raw = (item.rawName || item.name || "").toLowerCase();
  const name = item.name || item.rawName || "工具";
  if (raw.includes("ask_user")) {
    return { label: "等待回答", icon: "chatbubble-ellipses-outline" };
  }
  if (raw.includes("read_file") || raw.includes("file_read")) {
    return { label: "已读取文件", icon: "document-text-outline" };
  }
  if (
    raw.includes("write_file") ||
    raw.includes("edit_file") ||
    raw.includes("apply_patch")
  ) {
    return { label: "已修改文件", icon: "create-outline" };
  }
  if (
    raw.includes("glob") ||
    raw.includes("grep") ||
    raw.startsWith("ls") ||
    raw.includes("find") ||
    raw.includes("file_search")
  ) {
    return { label: "已查找文件", icon: "folder-open-outline" };
  }
  if (
    raw.includes("shell") ||
    raw.includes("bash") ||
    raw.includes("exec") ||
    raw.includes("command")
  ) {
    return { label: "已执行命令", icon: "terminal-outline" };
  }
  if (raw.includes("browser")) {
    return { label: "已操作浏览器", icon: "globe-outline" };
  }
  if (raw.includes("web_search") || raw.includes("search")) {
    return { label: "已搜索网络", icon: "search-outline" };
  }
  if (raw.includes("fetch") || raw.includes("http") || raw.includes("url")) {
    return { label: "已获取网页", icon: "cloud-download-outline" };
  }
  if (
    raw.includes("task") ||
    raw.includes("subagent") ||
    raw.includes("ask_agent")
  ) {
    return { label: "已委派子任务", icon: "git-branch-outline" };
  }
  if (raw.startsWith("app_")) {
    return { label: name, icon: "grid-outline" };
  }
  if (raw.includes("image") || raw.includes("video") || raw.includes("media")) {
    return { label: name, icon: "image-outline" };
  }
  return { label: `已调用 · ${name}`, icon: "build-outline" };
}

/** Tool step as a one-line status row; raw output stays behind an expand. */
function ToolRow({ item, live }: { item: ToolTimelineItem; live: boolean }) {
  const [open, setOpen] = useState(false);
  const card = item.result ? parseAppCard(item.result) : null;
  const meta = card
    ? { label: `小程序 · ${card.name}`, icon: "grid-outline" as const }
    : toolChipMeta(item);
  const running = live && !(item.result && item.result.trim());
  return (
    <View>
      <Pressable
        style={styles.stepRow}
        onPress={() => setOpen((value) => !value)}
        accessibilityLabel={meta.label}
      >
        <Ionicons name={meta.icon} size={14} color={color.teal} />
        <Text style={styles.stepRowText} numberOfLines={1}>
          {meta.label}
        </Text>
        {running ? (
          <ActivityIndicator size="small" color={color.teal} />
        ) : null}
        <Ionicons
          name={open ? "chevron-up" : "chevron-down"}
          size={13}
          color={color.faint}
        />
      </Pressable>
      {open ? (
        <View style={styles.toolDetail}>
          <Text style={styles.stepToolName}>{item.rawName || item.name}</Text>
          {card ? (
            // The promoted card already renders above; never dump its JSON.
            <Text style={styles.stepHint}>小程序卡片已折叠</Text>
          ) : (
            <View style={styles.toolBox}>
              <ScrollView style={styles.toolScroll} nestedScrollEnabled>
                <Text style={styles.toolText} selectable>
                  {item.result && item.result.trim()
                    ? item.result
                    : running
                      ? "运行中…"
                      : "已调用（无返回内容）"}
                </Text>
              </ScrollView>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

/**
 * One collapsible “已完成 / 正在处理” pill for the turn's process: narration
 * text, thinking rows and tool rows. The final answer renders outside it.
 */
function ProcessGroup({
  items,
  live,
}: {
  items: { item: ChatTimelineItem; index: number }[];
  live: boolean;
}) {
  // Expanded while running; folds into a one-line summary once the turn
  // settles. Manual toggles hold while live: only the transition flips it.
  const [open, setOpen] = useState(live);
  const prevLive = useRef(live);
  useEffect(() => {
    if (prevLive.current === live) {
      return;
    }
    prevLive.current = live;
    setOpen(live);
  }, [live]);

  if (items.length === 0) {
    return null;
  }
  const toolCount = items.filter(({ item }) => item.kind === "tool").length;
  const thinkingCount = items.filter(
    ({ item }) => item.kind === "thinking",
  ).length;
  const last = items[items.length - 1]?.item;
  const liveHint = live
    ? last?.kind === "thinking"
      ? "深度思考中…"
      : last?.kind === "tool" && !last.result?.trim()
        ? "正在调用工具"
        : "整理结果中"
    : null;
  const summary =
    toolCount > 0 && thinkingCount > 0
      ? `已调用 ${toolCount} 次工具 · ${thinkingCount} 次深度思考`
      : toolCount > 0
        ? `已调用 ${toolCount} 次工具`
        : thinkingCount > 0
          ? `${thinkingCount} 次深度思考`
          : `已完成 · ${items.length} 步`;

  return (
    <View>
      <Pressable
        style={styles.processHeader}
        onPress={() => setOpen((value) => !value)}
        accessibilityLabel={open ? "收起处理过程" : "展开处理过程"}
      >
        <Ionicons
          name={live ? "sync-outline" : "checkmark-circle-outline"}
          size={14}
          color={live ? color.teal : color.muted}
        />
        <Text style={styles.processTitle}>{liveHint ?? summary}</Text>
        <Ionicons
          name={open ? "chevron-up" : "chevron-down"}
          size={14}
          color={color.faint}
        />
      </Pressable>
      {open ? (
        <View style={styles.processBody}>
          {items.map(({ item, index }) => {
            if (item.kind === "thinking") {
              return (
                <View key={`thinking-${index}`} style={styles.thinkBlock}>
                  <View style={styles.thinkLabelRow}>
                    <Ionicons
                      name="sparkles-outline"
                      size={12}
                      color={color.muted}
                    />
                    <Text style={styles.thinkLabel}>
                      {live ? "思考中" : "深度思考"}
                    </Text>
                  </View>
                  <Markdown style={processMarkdownStyles}>
                    {balanceStreamingMarkdown(item.text || "…")}
                  </Markdown>
                </View>
              );
            }
            if (item.kind === "tool") {
              return (
                <ToolRow key={`tool-${index}`} item={item} live={live} />
              );
            }
            return (
              <Markdown key={`text-${index}`} style={processMarkdownStyles}>
                {balanceStreamingMarkdown(item.text || "…")}
              </Markdown>
            );
          })}
          <Pressable
            style={styles.processCollapse}
            onPress={() => setOpen(false)}
            accessibilityLabel="收起处理过程"
          >
            <Ionicons name="chevron-up" size={13} color={color.muted} />
            <Text style={styles.processCollapseText}>收起</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const TurnRow = memo(function TurnRow({
  turn,
  live = false,
  httpClient,
  scopeKey,
  agentId,
  threadId,
  onOpenApp,
  onReverted,
  onRetrySend,
}: {
  turn: PresentedTurn;
  live?: boolean;
  httpClient: HttpClient;
  scopeKey: string;
  agentId: string;
  threadId: string | null;
  onOpenApp: (app: MiniAppLaunch) => void;
  onReverted: () => void;
  onRetrySend: (text: string, attachments?: TurnAttachment[]) => void;
}) {
  if (turn.kind === "user") {
    const attachments = turn.attachments ?? [];
    return (
      <View style={styles.userTurn}>
        {turn.text ? (
          <View style={styles.userBubble}>
            <Text style={styles.userText}>{turn.text}</Text>
          </View>
        ) : null}
        {attachments.length > 0 ? (
          <View style={styles.userAttachments}>
            <AttachmentList attachments={attachments} agentId={agentId} />
          </View>
        ) : null}
      </View>
    );
  }
  if (turn.kind === "assistant") {
    const timeline =
      turn.timeline ??
      (turn.text ? [{ kind: "text" as const, text: turn.text }] : []);
    const attachments = turn.attachments ?? [];
    // The answer is the last non-empty text segment; trailing tool calls stay
    // in the process view so a turn that ends in a tool still shows its answer.
    const answerIndex = lastAnswerIndex(timeline);
    const processItems: { item: ChatTimelineItem; index: number }[] = [];
    const cards: { index: number; data: AppCardData }[] = [];
    timeline.forEach((item, index) => {
      const card = turn.appCards?.get(index);
      if (card) {
        cards.push({ index, data: card });
      } else if (index !== answerIndex) {
        processItems.push({ item, index });
      }
    });
    const answer = answerIndex >= 0 ? timeline[answerIndex] : null;
    return (
      <View style={styles.assistantTurn}>
        {timeline.length === 0 ? (
          attachments.length > 0 ? null : (
            <Text style={styles.assistantPending}>…</Text>
          )
        ) : (
          <>
            <ProcessGroup items={processItems} live={live} />
            {cards.map(({ index, data }) => (
              <ChatAppCard
                key={`card-${index}`}
                card={data}
                httpClient={httpClient}
                scopeKey={scopeKey}
                onOpen={onOpenApp}
              />
            ))}
            {answer?.kind === "text" ? (
              <Markdown style={markdownStyles}>
                {balanceStreamingMarkdown(answer.text || "…")}
              </Markdown>
            ) : null}
          </>
        )}
        {attachments.length > 0 ? (
          <AttachmentList attachments={attachments} agentId={agentId} />
        ) : null}
        {turn.editedFiles?.length ? (
          <EditedFilesCard
            paths={turn.editedFiles}
            agentId={agentId}
            threadId={threadId}
            messageId={turn.serverId ?? null}
            onReverted={onReverted}
          />
        ) : null}
      </View>
    );
  }
  if (turn.kind === "hitl") {
    const label =
      turn.questions.length > 0
        ? turn.status === "pending"
          ? "需要回答"
          : "已回答"
        : turn.status === "rejected"
          ? "已拒绝"
          : turn.resolution === "allow_all"
            ? "本会话已允许全部"
            : turn.resolution === "allow_tool"
              ? "本会话已允许该工具"
              : turn.status === "approved"
                ? "已批准"
                : "需要确认";
    const pending = turn.status === "pending";
    return (
      <View style={[styles.noticeRow, pending ? styles.noticePending : null]}>
        <Ionicons
          name={
            pending
              ? "shield-checkmark-outline"
              : turn.status === "rejected"
                ? "close-circle-outline"
                : "checkmark-circle-outline"
          }
          size={15}
          color={pending ? color.warning : color.muted}
        />
        <View style={styles.noticeBody}>
          <Text style={styles.noticeTitle}>{label}</Text>
          <Text style={styles.noticeText}>{turn.summary}</Text>
          {turn.message ? (
            <Text style={styles.noticeMessage}>{turn.message}</Text>
          ) : null}
        </View>
      </View>
    );
  }
  const canRetry =
    turn.retryText !== undefined || (turn.retryAttachments?.length ?? 0) > 0;
  return (
    <View style={styles.errorRow}>
      <Ionicons name="alert-circle-outline" size={15} color={color.danger} />
      <View style={styles.errorBody}>
        <Text style={styles.errorText}>{turn.text}</Text>
        {canRetry ? (
          <Pressable
            style={styles.retrySend}
            onPress={() =>
              onRetrySend(turn.retryText ?? "", turn.retryAttachments)
            }
            accessibilityLabel="重试发送"
          >
            <Text style={styles.retrySendText}>重试发送</Text>
          </Pressable>
        ) : null}
      </View>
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
    sessionScope,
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
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<AgentArtifact[]>([]);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoadingOlder, setHistoryLoadingOlder] = useState(false);
  const [historyPreparing, setHistoryPreparing] = useState(false);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const historyReadyRef = useRef(false);
  const historyMetaRef = useRef({
    nextOffset: HISTORY_PAGE_SIZE,
    hasMore: false,
    loading: false,
  });
  // Set when this screen missed part of a turn (joined mid-turn or reconnected);
  // the projection only learns the turn at its end, so refresh then.
  const needsCatchUpRef = useRef(false);
  const voiceRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const voiceState = useAudioRecorderState(voiceRecorder);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const sttAvailableRef = useRef<boolean | null>(null);
  const deviceTools = useMemo(() => getDeviceTools(), []);
  const autoDeviceRef = useRef<string | null>(null);
  const maxUploadMbRef = useRef<number | null>(null);
  const scopeKey = sessionScope;
  const presentedTurns = useMemo(() => annotateAppCards(chat.turns), [chat.turns]);

  const socketRef = useRef<ChatSocket | null>(null);
  const threadIdRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(token);
  const bufferRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const responseWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [responseWarning, setResponseWarning] = useState(false);
  const sendingRef = useRef(false);
  const listRef = useRef<FlatList<PresentedTurn>>(null);
  const listAtBottomRef = useRef(true);
  // "initial" follows a loaded thread to its latest message; "send" follows
  // the user's own message. Both stop at a deadline (FlatList renders history
  // in batches) or as soon as the user drags the list. Expanding a tool or
  // thinking block does neither, so reading older content is not interrupted.
  const pendingScrollRef = useRef<"initial" | "send" | null>(null);
  const scrollFollowUntilRef = useRef(0);
  const hitlAbortRef = useRef<AbortController | null>(null);
  const [scrollEdges, setScrollEdges] = useState({ top: true, bottom: true });
  const [miniPanelVisible, setMiniPanelVisible] = useState(false);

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
      setMiniPanelVisible(open);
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

  /** Quiet until the first server frame, then the "no response" hint clears. */
  const clearResponseWatchdog = useCallback(() => {
    if (responseWatchdogRef.current !== null) {
      clearTimeout(responseWatchdogRef.current);
      responseWatchdogRef.current = null;
    }
    setResponseWarning(false);
  }, []);

  const armResponseWatchdog = useCallback(() => {
    if (responseWatchdogRef.current !== null) {
      clearTimeout(responseWatchdogRef.current);
    }
    setResponseWarning(false);
    responseWatchdogRef.current = setTimeout(() => {
      responseWatchdogRef.current = null;
      setResponseWarning(true);
    }, 20_000);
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

  const loadArtifacts = useCallback(
    async (threadId: string | null) => {
      if (!threadId || !agentId) {
        return;
      }
      try {
        const items = await listThreadArtifacts(httpClient, agentId, threadId);
        setArtifacts(items);
      } catch (err) {
        console.log("[chat] artifacts failed", err);
      }
    },
    [agentId, httpClient],
  );

  const fetchTurnsPage = useCallback(
    async (threadId: string, offset: number) => {
      const page = await new ThreadsApi(httpClient).history(agentId, threadId, {
        limit: HISTORY_PAGE_SIZE,
        offset,
      });
      return { page, turns: turnsFromHistory(page.messages, agentId) };
    },
    [agentId, httpClient],
  );

  /** Scroll-up pagination: prepend the next older window. */
  const loadOlder = useCallback(async () => {
    const threadId = threadIdRef.current;
    const meta = historyMetaRef.current;
    if (
      !threadId ||
      !historyReadyRef.current ||
      !meta.hasMore ||
      meta.loading
    ) {
      return;
    }
    meta.loading = true;
    setHistoryLoadingOlder(true);
    setHistoryNotice(null);
    try {
      const { page, turns } = await fetchTurnsPage(threadId, meta.nextOffset);
      if (threadIdRef.current !== threadId) {
        return;
      }
      dispatch({ type: "historyPrepended", threadId, turns });
      meta.nextOffset += HISTORY_PAGE_SIZE;
      meta.hasMore = page.has_more === true;
      setHistoryHasMore(meta.hasMore);
    } catch (err) {
      setHistoryNotice(loginErrorMessage(err));
    } finally {
      meta.loading = false;
      setHistoryLoadingOlder(false);
    }
  }, [fetchTurnsPage]);

  /**
   * Reload the newest page and merge it (older pages and the live tail stay).
   * Used for the manual retry and to fill turns missed mid-join / on reconnect.
   */
  const refreshHistory = useCallback(
    async (silent = false) => {
      const threadId = threadIdRef.current;
      if (!threadId) {
        return;
      }
      try {
        const { page, turns } = await fetchTurnsPage(threadId, 0);
        if (threadIdRef.current !== threadId) {
          return;
        }
        if (page.history_loading) {
          if (!silent) {
            setHistoryNotice("历史仍在整理，请稍后再试。");
          }
          return;
        }
        dispatch({
          type: "historyRefreshed",
          threadId,
          turns,
          turnActive: page.turn_active === true,
        });
        needsCatchUpRef.current = page.turn_active === true;
        // A manual retry can be the first successful load (projection was
        // still building): enable pagination from the base page.
        if (!historyReadyRef.current) {
          historyReadyRef.current = true;
          const hasMore = page.has_more === true;
          historyMetaRef.current = {
            nextOffset: HISTORY_PAGE_SIZE,
            hasMore,
            loading: false,
          };
          setHistoryHasMore(hasMore);
        }
        if (!silent) {
          setHistoryNotice(null);
        }
      } catch (err) {
        if (!silent) {
          setHistoryNotice(loginErrorMessage(err));
        }
      }
    },
    [fetchTurnsPage],
  );

  const handleFrame = useCallback(
    (frame: ServerFrame) => {
      // Any frame proves the server is talking; drop the silence warning.
      clearResponseWatchdog();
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
      const turnSettled =
        frame.type === "done" ||
        frame.type === "turn.ended" ||
        frame.type === "error" ||
        (frame.type === "turn_status" &&
          (frame as { active?: unknown }).active !== true);
      if (turnSettled) {
        void loadSessionApps(threadIdRef.current);
        void loadArtifacts(threadIdRef.current);
        // The projection gets the turn when it ends; fill anything missed
        // while this screen was disconnected or joined late.
        if (needsCatchUpRef.current) {
          void refreshHistory(true);
        }
      }
    },
    [clearResponseWatchdog, flush, loadArtifacts, loadSessionApps, refreshHistory],
  );

  useEffect(() => {
    return () => {
      hitlAbortRef.current?.abort();
      if (responseWatchdogRef.current !== null) {
        clearTimeout(responseWatchdogRef.current);
        responseWatchdogRef.current = null;
      }
    };
  }, [agentId, existingThreadId]);

  const resumePending = useCallback(
    async (
      pending: HitlPending,
      decisions: HitlDecision[],
      policy?: HitlPolicy,
    ) => {
      const threadId =
        pending.threadId ?? threadIdRef.current ?? chat.threadId;
      if (!agentId || !threadId) {
        return;
      }
      hitlAbortRef.current?.abort();
      const controller = new AbortController();
      hitlAbortRef.current = controller;
      try {
        await new ChatApi(httpClient).resumeHitl(
          agentId,
          {
            thread_id: threadId,
            decisions,
            ...(pending.pendingId ? { pending_id: pending.pendingId } : {}),
            ...(policy ? { hitl_policy: policy } : {}),
          },
          handleFrame,
          {
            signal: controller.signal,
            // Clear the dock once the server accepts and the turn resumes.
            onOpen: () => dispatch({ type: "hitlDecide" }),
          },
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          dispatch({ type: "hitlFailed", message: loginErrorMessage(err) });
        }
      } finally {
        if (hitlAbortRef.current === controller) {
          hitlAbortRef.current = null;
        }
      }
    },
    [agentId, chat.threadId, handleFrame, httpClient],
  );

  const decideHitl = useCallback(
    (decisions: HitlDecision[], policy?: HitlPolicy) => {
      const pending = chat.hitl;
      if (!pending || pending.submitting) {
        return;
      }
      dispatch({ type: "hitlSubmitting" });
      void resumePending(pending, decisions, policy);
    },
    [chat.hitl, resumePending],
  );

  /**
   * Device tools run on the phone, not the server. Approving executes each
   * device action locally and resumes with one `respond` decision per action;
   * non-device actions in a mixed pause still use approve/reject.
   */
  const decideDevice = useCallback(
    async (approved: boolean) => {
      const pending = chat.hitl;
      if (!pending || pending.submitting) {
        return;
      }
      dispatch({ type: "hitlSubmitting" });
      const decisions: HitlDecision[] = [];
      for (const action of pending.actions) {
        const tool = deviceTools.find((candidate) => candidate.name === action.name);
        if (!tool) {
          decisions.push(
            approved
              ? { type: "approve" }
              : { type: "reject", message: "Rejected by user" },
          );
          continue;
        }
        if (!approved) {
          decisions.push({ type: "reject", message: "The user declined." });
          continue;
        }
        const result = await dispatchDeviceTool(
          deviceTools,
          action.name,
          action.args ?? {},
        );
        decisions.push({
          type: "respond",
          message: JSON.stringify(
            result.ok ? result.output : { error: result.error },
          ),
        });
      }
      await resumePending(pending, decisions);
    },
    [chat.hitl, deviceTools, resumePending],
  );

  useEffect(() => {
    const pending = chat.hitl;
    if (!pending || pending.submitting || pending.questions.length > 0) {
      return;
    }
    const tools = pending.actions.map((action) =>
      deviceTools.find((tool) => tool.name === action.name),
    );
    if (tools.length === 0 || tools.some((tool) => !tool)) {
      return;
    }
    // Read-only device calls (calendar list, contact search) run without a
    // card; writes and OS hand-offs still ask.
    if (tools.some((tool) => tool!.requiresConfirmation)) {
      return;
    }
    const key = `${pending.pendingId}:${pending.actions
      .map((action) => action.name)
      .join(",")}`;
    if (autoDeviceRef.current === key) {
      return;
    }
    autoDeviceRef.current = key;
    void decideDevice(true);
  }, [chat.hitl, decideDevice, deviceTools]);

  useEffect(() => {
    if (!baseUrl || !token || !user || !agentId) {
      return;
    }
    let disposed = false;
    setStarting(true);
    setError(null);
    setSessionApps([]);
    threadIdRef.current = null;
    historyReadyRef.current = false;
    needsCatchUpRef.current = false;
    historyMetaRef.current = {
      nextOffset: HISTORY_PAGE_SIZE,
      hasMore: false,
      loading: false,
    };
    setHistoryHasMore(false);
    setHistoryLoadingOlder(false);
    setHistoryPreparing(false);
    setHistoryNotice(null);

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
        } else if (next === "reconnecting" || next === "closed") {
          // Missed frames are not replayed on resubscribe; refill at turn end.
          needsCatchUpRef.current = true;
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
            setHistoryPreparing(true);
            let page = await threads.history(agentId, existingThreadId, {
              limit: HISTORY_PAGE_SIZE,
              offset: 0,
            });
            // Legacy threads build their projection in the background; retry
            // with the server-provided delay (bounded, like the web client).
            let projectionAttempts = 0;
            while (
              page.history_loading &&
              projectionAttempts < 20 &&
              !disposed
            ) {
              projectionAttempts += 1;
              const wait = Math.max(
                500,
                Math.min(page.history_retry_after_ms ?? 1500, 5000),
              );
              await new Promise((resolve) => setTimeout(resolve, wait));
              if (disposed) {
                return;
              }
              page = await threads.history(agentId, existingThreadId, {
                limit: HISTORY_PAGE_SIZE,
                offset: 0,
              });
            }
            if (!disposed) {
              const turns = turnsFromHistory(page.messages, agentId);
              const counts = processCountsFromHistory(page.messages);
              const pendingHitl = parseHitlRequest(
                page.hitl_pending,
                "需要确认",
              );
              const restoredHitl: HitlPending | undefined = pendingHitl
                ? { ...pendingHitl, threadId: existingThreadId }
                : undefined;
              pendingScrollRef.current = "initial";
              scrollFollowUntilRef.current = Date.now() + 1500;
              dispatch({
                type: "historyLoaded",
                threadId: existingThreadId,
                turns,
                hitl: restoredHitl,
                turnActive: page.turn_active === true,
                process: {
                  ...emptyProcessCounts(),
                  tools: counts.tools,
                  thinking: counts.thinking,
                },
                trace: stepsFromHistory(page.messages),
              });
              historyReadyRef.current = true;
              const hasMore = !page.history_loading && page.has_more === true;
              historyMetaRef.current = {
                nextOffset: HISTORY_PAGE_SIZE,
                hasMore,
                loading: false,
              };
              setHistoryHasMore(hasMore);
              setHistoryNotice(
                page.history_loading
                  ? "历史仍在整理，稍后点击重试。"
                  : null,
              );
              // Joined while a turn is running: its earlier thinking/tools are
              // not in the projection yet — refill once the turn settles.
              needsCatchUpRef.current =
                page.turn_active === true || needsCatchUpRef.current;
              setStarting(false);
            }
          } catch (err) {
            if (!disposed) {
              setError(loginErrorMessage(err));
              setStarting(false);
            }
          } finally {
            if (!disposed) {
              setHistoryPreparing(false);
            }
          }
          void threads.markRead(agentId, existingThreadId).catch(() => undefined);
          void loadSessionApps(existingThreadId);
          void loadArtifacts(existingThreadId);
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
        void loadArtifacts(created.thread_id);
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
    loadArtifacts,
    loadSessionApps,
    existingThreadId,
    dropSession,
    router,
  ]);

  useEffect(() => {
    setPendingAttachments([]);
    setAttachMenuOpen(false);
    setArtifacts([]);
    setArtifactsOpen(false);
  }, [agentId, existingThreadId]);

  const uploadPending = useCallback(
    async (item: PendingAttachment) => {
      if (!agentId) {
        return;
      }
      try {
        const maxMb =
          maxUploadMbRef.current ??
          (await new SettingsApi(httpClient).getMaxUploadMb());
        maxUploadMbRef.current = maxMb;
        if (exceedsUploadLimit(item.size, maxMb)) {
          setPendingAttachments((previous) =>
            previous.map((candidate) =>
              candidate.id === item.id
                ? { ...candidate, status: "failed" }
                : candidate,
            ),
          );
          setError(`文件超过 ${maxMb} MB 上限`);
          return;
        }
        const result = await uploadPickedAttachment(httpClient, agentId, {
          uri: item.uri,
          filename: item.filename,
          mime_type: item.mime_type,
          size: item.size,
          kind: item.kind,
        });
        const attachment = toTurnAttachment(result, {
          localUri: item.kind === "image" ? item.uri : undefined,
        });
        if (attachment.type !== "file") {
          // The upload response points at the download endpoint; inline media
          // needs the preview endpoint for image/video/audio rendering.
          attachment.url = mediaPreviewPath(
            agentId,
            result.workspace_path,
            result.media_type,
          );
        }
        setPendingAttachments((previous) =>
          previous.map((candidate) =>
            candidate.id === item.id
              ? { ...candidate, status: "ready", attachment }
              : candidate,
          ),
        );
      } catch (err) {
        setPendingAttachments((previous) =>
          previous.map((candidate) =>
            candidate.id === item.id
              ? { ...candidate, status: "failed" }
              : candidate,
          ),
        );
        setError(loginErrorMessage(err));
      }
    },
    [agentId, httpClient],
  );

  const addPickedAttachments = useCallback(
    (picked: PickedAttachment[]) => {
      if (picked.length === 0) {
        return;
      }
      const stamp = Date.now();
      const items: PendingAttachment[] = picked.map((item, index) => ({
        id: `att-${stamp}-${index}-${Math.random().toString(36).slice(2, 6)}`,
        uri: item.uri,
        filename: item.filename,
        mime_type: item.mime_type,
        size: item.size,
        kind: item.kind,
        status: "uploading",
      }));
      setPendingAttachments((previous) => [...previous, ...items]);
      void Promise.all(items.map((item) => uploadPending(item)));
    },
    [uploadPending],
  );

  const pickAndUpload = useCallback(
    async (source: "library" | "camera" | "files") => {
      try {
        const picked =
          source === "files" ? await pickDocuments() : await pickImages(source);
        addPickedAttachments(picked);
      } catch (err) {
        setError(loginErrorMessage(err));
      }
    },
    [addPickedAttachments],
  );

  const retryAttachment = useCallback(
    (id: string) => {
      const item = pendingAttachments.find((candidate) => candidate.id === id);
      if (!item) {
        return;
      }
      const next: PendingAttachment = { ...item, status: "uploading" };
      setPendingAttachments((previous) =>
        previous.map((candidate) => (candidate.id === id ? next : candidate)),
      );
      void uploadPending(next);
    },
    [pendingAttachments, uploadPending],
  );

  const removeAttachment = useCallback((id: string) => {
    setPendingAttachments((previous) =>
      previous.filter((candidate) => candidate.id !== id),
    );
  }, []);

  const readyAttachments = pendingAttachments
    .filter(
      (item): item is PendingAttachment & { attachment: TurnAttachment } =>
        item.status === "ready" && item.attachment !== undefined,
    )
    .map((item) => item.attachment);
  const attachmentsUploading = pendingAttachments.some(
    (item) => item.status === "uploading",
  );
  const attachmentsFailed = pendingAttachments.some(
    (item) => item.status === "failed",
  );

  const startVoice = useCallback(async () => {
    if (!agentId || chat.busy || voiceBusy || voiceState.isRecording) {
      return;
    }
    try {
      if (sttAvailableRef.current === null) {
        const active = await new VoiceApi(httpClient).getActive();
        sttAvailableRef.current = Boolean(active.stt);
        if (!active.stt) {
          setError("未配置语音识别服务");
          return;
        }
      } else if (!sttAvailableRef.current) {
        setError("未配置语音识别服务");
        return;
      }
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setError("需要麦克风权限");
        return;
      }
      await voiceRecorder.prepareToRecordAsync();
      voiceRecorder.record();
    } catch (err) {
      setError(loginErrorMessage(err));
    }
  }, [
    agentId,
    chat.busy,
    httpClient,
    voiceBusy,
    voiceRecorder,
    voiceState.isRecording,
  ]);

  const stopVoice = useCallback(
    async (transcribe: boolean) => {
      if (!voiceState.isRecording) {
        return;
      }
      setVoiceBusy(true);
      try {
        await voiceRecorder.stop();
        const uri = voiceRecorder.uri;
        if (!transcribe || !uri) {
          return;
        }
        const file = new File(uri);
        const bytes = await file.arrayBuffer();
        const blob = new Blob([bytes], { type: "audio/mp4" });
        const result = await new VoiceApi(httpClient).transcribe(
          blob,
          "zh-CN",
          undefined,
          "recording.m4a",
        );
        const text = (result.text || "").trim();
        if (!text) {
          setError("没有识别到语音内容");
          return;
        }
        setDraft((previous) =>
          previous.trim() ? `${previous.trim()} ${text}` : text,
        );
      } catch (err) {
        setError(loginErrorMessage(err));
      } finally {
        setVoiceBusy(false);
      }
    },
    [httpClient, voiceRecorder, voiceState.isRecording],
  );

  // Stay tappable while reconnecting: send() waits briefly for the socket and
  // keeps the draft on failure instead of a dead button.
  const canSend =
    !starting &&
    !chat.busy &&
    chat.threadId !== null &&
    (draft.trim().length > 0 || readyAttachments.length > 0) &&
    !attachmentsUploading &&
    !attachmentsFailed &&
    !voiceState.isRecording &&
    !voiceBusy;

  const lastPresented = presentedTurns[presentedTurns.length - 1];
  // The user bubble is already on screen; this keeps a visible "waiting"
  // state until the server's first frame creates the assistant turn.
  const awaitingReply =
    chat.streaming && !chat.hitl && lastPresented?.kind === "user";

  /**
   * Optimistic send: the user bubble lands immediately, then the socket
   * either starts the turn (watchdog armed) or fails into a retryable row.
   */
  const sendPayload = useCallback(
    (
      text: string,
      attachments: TurnAttachment[],
      threadId: string,
      appendUser = true,
    ) => {
      pendingScrollRef.current = "send";
      scrollFollowUntilRef.current = Date.now() + 800;
      if (appendUser) {
        dispatch({
          type: "userSend",
          text,
          attachments: attachments.length > 0 ? attachments : undefined,
        });
      } else {
        dispatch({ type: "resendStarted" });
      }
      const ok =
        socketRef.current?.sendUserTurn({
          text,
          thread_id: threadId,
          attachments: attachments.length > 0 ? attachments : undefined,
          // Declare what this phone can run before the model sees its tools.
          device_tools: deviceTools.map((tool) => tool.name),
        }) === true;
      if (ok) {
        armResponseWatchdog();
      } else {
        dispatch({
          type: "sendFailed",
          message: "连接未就绪，请稍后重试",
          retryText: text,
          retryAttachments: attachments.length > 0 ? attachments : undefined,
        });
      }
      return ok;
    },
    [armResponseWatchdog, deviceTools],
  );

  const send = async () => {
    const text = draft.trim();
    if (
      (!text && readyAttachments.length === 0) ||
      !chat.threadId ||
      chat.busy ||
      attachmentsUploading ||
      attachmentsFailed
    ) {
      return;
    }
    if (sendingRef.current) {
      return;
    }
    sendingRef.current = true;
    try {
      // A brief blip should not eat the message: give the socket a moment,
      // then fail into the retryable row instead of silently dropping it.
      if (status !== "open") {
        const socket = socketRef.current;
        const ready = socket ? await socket.waitUntilOpen(2500) : false;
        if (!ready) {
          setError("连接未就绪，请稍后重试");
          return; // keep the draft + attachments
        }
        setError(null);
      }
      console.log("[chat] send", text.length, "attachments", readyAttachments.length);
      setDraft("");
      setPendingAttachments([]);
      sendPayload(text, readyAttachments, chat.threadId);
    } finally {
      sendingRef.current = false;
    }
  };

  const retrySend = useCallback(
    (text: string, attachments?: TurnAttachment[]) => {
      if (!chat.threadId || chat.busy) {
        return;
      }
      dispatch({ type: "clearRetry", retryText: text });
      // The original optimistic user bubble is still on screen.
      sendPayload(text, attachments ?? [], chat.threadId, false);
    },
    [chat.busy, chat.threadId, sendPayload],
  );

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
      router.replace("/experts");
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
          {artifacts.length > 0 ? (
            <Pressable
              onPress={() => setArtifactsOpen(true)}
              hitSlop={8}
              style={styles.sessionAppsButton}
              accessibilityLabel={`本会话文件 ${artifacts.length}`}
            >
              <Ionicons name="folder-outline" size={16} color={color.ink} />
              <Text style={styles.sessionAppsCount}>{artifacts.length}</Text>
            </Pressable>
          ) : null}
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
          {chat.busy && !chat.hitl ? (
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
            data={presentedTurns}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onStartReachedThreshold={0.3}
            onStartReached={() => {
              if (historyHasMore && !historyLoadingOlder) {
                void loadOlder();
              }
            }}
            ListHeaderComponent={
              historyLoadingOlder ? (
                <View style={styles.historyLoader}>
                  <ActivityIndicator size="small" color={color.teal} />
                  <Text style={styles.historyLoaderText}>
                    正在加载更早消息…
                  </Text>
                </View>
              ) : historyHasMore ? (
                <Pressable
                  style={styles.historyLoader}
                  onPress={() => void loadOlder()}
                  accessibilityLabel="加载更早消息"
                >
                  <Text style={styles.historyLoaderText}>
                    {historyNotice ?? "加载更早消息"}
                  </Text>
                </Pressable>
              ) : historyNotice ? (
                <Pressable
                  style={styles.historyLoader}
                  onPress={() => void refreshHistory()}
                  accessibilityLabel="重试加载历史"
                >
                  <Text style={styles.historyLoaderText}>
                    {historyNotice}（点击重试）
                  </Text>
                </Pressable>
              ) : undefined
            }
            ListFooterComponent={
              awaitingReply ? (
                <View style={styles.pendingRow}>
                  {responseWarning ? (
                    <>
                      <Ionicons
                        name="cloud-offline-outline"
                        size={14}
                        color={color.warning}
                      />
                      <Text style={styles.pendingWarnText}>
                        服务器暂未响应，可稍候或点击右上角停止
                      </Text>
                    </>
                  ) : (
                    <>
                      <ActivityIndicator size="small" color={color.teal} />
                      <Text style={styles.pendingText}>正在思考…</Text>
                    </>
                  )}
                </View>
              ) : undefined
            }
            onContentSizeChange={() => {
              if (pendingScrollRef.current) {
                if (Date.now() <= scrollFollowUntilRef.current) {
                  listRef.current?.scrollToEnd({ animated: false });
                  return;
                }
                pendingScrollRef.current = null;
              }
              // Only live output follows the bottom. Expanding a tool or
              // thinking block must leave the viewport where the user put it.
              if (chat.streaming && listAtBottomRef.current) {
                listRef.current?.scrollToEnd({ animated: false });
              }
            }}
            onScrollBeginDrag={() => {
              // Explicit user intent wins over the initial/send follow.
              pendingScrollRef.current = null;
            }}
            onScroll={(event) => {
              const { contentOffset, layoutMeasurement, contentSize } =
                event.nativeEvent;
              const atTop = contentOffset.y <= 12;
              const atBottom =
                contentOffset.y + layoutMeasurement.height >=
                contentSize.height - 24;
              listAtTopRef.current = atTop;
              listAtBottomRef.current = atBottom;
              setScrollEdges((previous) =>
                previous.top === atTop && previous.bottom === atBottom
                  ? previous
                  : { top: atTop, bottom: atBottom },
              );
            }}
            scrollEventThrottle={16}
            renderItem={({ item, index }) => (
              <TurnRow
                turn={item}
                live={chat.streaming && index === presentedTurns.length - 1}
                httpClient={httpClient}
                scopeKey={scopeKey}
                agentId={agentId}
                threadId={chat.threadId}
                onOpenApp={openSessionApp}
                onReverted={() => void loadArtifacts(chat.threadId)}
                onRetrySend={retrySend}
              />
            )}
            ListEmptyComponent={
              <View style={styles.empty}>
                {starting || historyPreparing ? (
                  <>
                    <ActivityIndicator color={color.teal} />
                    {historyPreparing ? (
                      <Text style={styles.emptyText}>正在整理历史…</Text>
                    ) : null}
                  </>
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
                        scopeKey={sessionScope}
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

          {!miniPanelVisible && (!scrollEdges.top || !scrollEdges.bottom) ? (
            <View style={styles.jumpControls} pointerEvents="box-none">
              {!scrollEdges.top ? (
                <Pressable
                  style={styles.jumpButton}
                  onPress={() =>
                    listRef.current?.scrollToOffset({ offset: 0, animated: true })
                  }
                  accessibilityLabel="回到顶部"
                >
                  <Ionicons name="arrow-up" size={18} color={color.ink} />
                </Pressable>
              ) : null}
              {!scrollEdges.bottom ? (
                <Pressable
                  style={styles.jumpButton}
                  onPress={() => {
                    listAtBottomRef.current = true;
                    listRef.current?.scrollToEnd({ animated: true });
                  }}
                  accessibilityLabel="回到最新消息"
                >
                  <Ionicons name="arrow-down" size={18} color={color.ink} />
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>

        {chat.hitl ? (
          <HitlDock
            pending={chat.hitl}
            onDecision={decideHitl}
            deviceActions={chat.hitl.actions.some((action) =>
              deviceTools.some((tool) => tool.name === action.name),
            )}
            onDeviceDecision={decideDevice}
          />
        ) : null}

        {voiceState.isRecording || voiceBusy ? (
          <View style={styles.voiceBar}>
            {voiceBusy ? (
              <ActivityIndicator size="small" color={color.teal} />
            ) : (
              <View style={styles.voiceDot} />
            )}
            <Text style={styles.voiceText}>
              {voiceBusy
                ? "正在识别…"
                : `录音中 ${formatDuration(voiceState.durationMillis)}`}
            </Text>
            {voiceState.isRecording ? (
              <>
                <Pressable
                  style={styles.voiceAction}
                  onPress={() => void stopVoice(true)}
                  accessibilityLabel="停止并识别"
                >
                  <Text style={styles.voiceActionText}>停止并识别</Text>
                </Pressable>
                <Pressable
                  style={styles.voiceCancel}
                  onPress={() => void stopVoice(false)}
                  accessibilityLabel="取消录音"
                >
                  <Text style={styles.voiceCancelText}>取消</Text>
                </Pressable>
              </>
            ) : null}
          </View>
        ) : null}

        <AttachmentTray
          items={pendingAttachments}
          onRemove={removeAttachment}
          onRetry={retryAttachment}
        />

        <View style={styles.composer}>
          <Pressable
            style={[
              styles.attachButton,
              chat.busy || !agentId ? styles.attachButtonDisabled : null,
            ]}
            onPress={() => setAttachMenuOpen(true)}
            disabled={chat.busy || !agentId}
            accessibilityLabel="添加附件"
          >
            <Ionicons name="add" size={22} color={color.muted} />
          </Pressable>
          <Pressable
            style={[
              styles.attachButton,
              voiceBusy || (chat.busy && !voiceState.isRecording)
                ? styles.attachButtonDisabled
                : null,
            ]}
            onPress={() =>
              voiceState.isRecording ? void stopVoice(true) : void startVoice()
            }
            disabled={voiceBusy || (chat.busy && !voiceState.isRecording)}
            accessibilityLabel={voiceState.isRecording ? "停止录音" : "语音输入"}
          >
            <Ionicons
              name={voiceState.isRecording ? "stop-circle-outline" : "mic-outline"}
              size={20}
              color={voiceState.isRecording ? color.danger : color.muted}
            />
          </Pressable>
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
            onPress={() => void send()}
            disabled={!canSend}
          >
            <Text style={styles.sendText}>发送</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      </SafeAreaView>
      <MiniAppOverlay launch={launch} onClose={() => setLaunch(null)} />
      <ArtifactDrawer
        visible={artifactsOpen}
        artifacts={artifacts}
        agentId={agentId}
        onClose={() => setArtifactsOpen(false)}
      />
      <Modal
        visible={attachMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAttachMenuOpen(false)}
      >
        <Pressable
          style={styles.attachBackdrop}
          onPress={() => setAttachMenuOpen(false)}
        >
          <View style={styles.attachMenu}>
            <Pressable
              style={styles.attachOption}
              onPress={() => {
                setAttachMenuOpen(false);
                void pickAndUpload("library");
              }}
            >
              <Ionicons name="images-outline" size={20} color={color.teal} />
              <Text style={styles.attachOptionText}>从相册选择</Text>
            </Pressable>
            <Pressable
              style={styles.attachOption}
              onPress={() => {
                setAttachMenuOpen(false);
                void pickAndUpload("camera");
              }}
            >
              <Ionicons name="camera-outline" size={20} color={color.teal} />
              <Text style={styles.attachOptionText}>拍照</Text>
            </Pressable>
            <Pressable
              style={styles.attachOption}
              onPress={() => {
                setAttachMenuOpen(false);
                void pickAndUpload("files");
              }}
            >
              <Ionicons
                name="document-attach-outline"
                size={20}
                color={color.teal}
              />
              <Text style={styles.attachOptionText}>选择文件</Text>
            </Pressable>
            <Pressable
              style={styles.attachCancel}
              onPress={() => setAttachMenuOpen(false)}
            >
              <Text style={styles.attachCancelText}>取消</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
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
  list: { padding: 16, paddingBottom: 48 },
  empty: { paddingTop: 80, alignItems: "center" },
  emptyText: { color: color.muted },
  userTurn: {
    alignSelf: "stretch",
    alignItems: "flex-end",
    gap: 6,
    marginBottom: 18,
  },
  userBubble: {
    maxWidth: "86%",
    borderRadius: radius.row,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: color.teal,
  },
  userText: { color: color.white, fontSize: 15, lineHeight: 21 },
  userAttachments: { maxWidth: "100%", alignItems: "flex-end" },
  assistantTurn: {
    alignSelf: "stretch",
    gap: 8,
    marginBottom: 18,
  },
  assistantPending: { fontSize: 15, color: color.muted },
  processHeader: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.chip,
    backgroundColor: color.surfaceMuted,
  },
  processTitle: {
    fontSize: 12,
    fontWeight: "500",
    color: color.textSecondary,
  },
  processBody: { marginTop: 6, paddingLeft: 2 },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 30,
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
  stepRowText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    color: color.inkSecondary,
  },
  thinkBlock: {
    marginLeft: 2,
    marginBottom: 10,
    paddingLeft: 10,
    borderLeftWidth: 2,
    borderLeftColor: color.line,
  },
  thinkLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 4,
  },
  thinkLabel: { fontSize: 10.5, color: color.muted, letterSpacing: 0.3 },
  processCollapse: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 6,
    marginTop: 2,
    borderRadius: radius.control,
  },
  processCollapseText: { fontSize: 11.5, color: color.muted },
  historyLoader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    marginBottom: 6,
  },
  historyLoaderText: { fontSize: 11.5, color: color.muted },
  toolDetail: { marginLeft: 22, marginBottom: 6, gap: 4 },
  stepToolName: {
    fontSize: 10.5,
    color: color.muted,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  stepHint: { fontSize: 11.5, color: color.muted },
  toolBox: {
    padding: 8,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  toolScroll: { maxHeight: 180 },
  toolText: {
    fontSize: 11,
    color: color.inkSecondary,
    lineHeight: 16,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  noticeRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginBottom: 18,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
  },
  noticePending: { backgroundColor: color.warningSoft },
  noticeBody: { flex: 1, minWidth: 0 },
  noticeTitle: {
    fontSize: 12.5,
    fontWeight: "600",
    color: color.textSecondary,
  },
  noticeText: { marginTop: 2, fontSize: 12, lineHeight: 17, color: color.muted },
  noticeMessage: { marginTop: 2, fontSize: 11.5, color: color.muted },
  errorRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginBottom: 18,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: radius.control,
    backgroundColor: color.dangerSoft,
  },
  errorBody: { flex: 1, minWidth: 0, gap: 6 },
  errorText: { fontSize: 13, lineHeight: 19, color: color.danger },
  retrySend: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.chip,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.dangerLine,
  },
  retrySendText: { fontSize: 12, fontWeight: "600", color: color.danger },
  pendingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
    paddingLeft: 2,
  },
  pendingText: { fontSize: 12.5, color: color.muted },
  pendingWarnText: { flex: 1, fontSize: 12.5, color: color.warning },
  jumpControls: {
    position: "absolute",
    right: 12,
    bottom: 12,
    gap: 8,
    zIndex: 20,
  },
  jumpButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    elevation: 4,
    shadowColor: color.ink,
    shadowOpacity: 0.12,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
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
  attachButton: {
    width: 36,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  attachButtonDisabled: { opacity: 0.4 },
  voiceBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.dangerSoft,
  },
  voiceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.danger,
  },
  voiceText: { flex: 1, fontSize: 12, color: color.danger },
  voiceAction: {
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.danger,
  },
  voiceActionText: { color: color.white, fontSize: 12, fontWeight: "600" },
  voiceCancel: { paddingHorizontal: 6, paddingVertical: 6 },
  voiceCancelText: { color: color.muted, fontSize: 12 },
  attachBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.28)",
  },
  attachMenu: {
    backgroundColor: color.surface,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 2,
  },
  attachOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    height: 50,
  },
  attachOptionText: { fontSize: 15, color: color.ink },
  attachCancel: {
    marginTop: 6,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  attachCancelText: { fontSize: 15, color: color.muted },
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

/** Compact markdown for narration inside the process card. */
const processMarkdownStyles = {
  ...markdownStyles,
  body: {
    ...markdownStyles.body,
    fontSize: 13,
    lineHeight: 19,
    color: color.inkSecondary,
  },
  paragraph: { ...markdownStyles.paragraph, marginBottom: 4 },
};
