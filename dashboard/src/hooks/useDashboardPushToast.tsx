import { App, Button, Space } from "antd";
import { Bell } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { buildDashboardNotifyWsUrl } from "../api/modules/wsNotifications";
import { getAuthToken } from "../api/request";
import { useAgent, type OctopAgent } from "../context/AgentContext";
import { appsApi } from "../api/modules/apps";
import { ExpertIcon } from "../pages/Experts/components/iconForName";
import { message } from "../utils/antdMessage";
import { apiErrorMessage } from "../utils/apiError";
import {
  ManagedAvatarMark,
  managedRunnerId,
} from "../pages/Experts/components/ManagedAvatarMark";
import {
  incomingShareProps,
  SharedAvatarMark,
} from "../components/SharedResourceBadge";
import {
  emitSessionEvent,
  invalidateHistory,
} from "../pages/Chat/hooks/chatStore";
import {
  claimSystemPush,
  markPushHandled,
  parseDashboardPushFrame,
  parseTurnEndedFrame,
  pushDedupeKey,
  readSystemNotifyPermission,
  resolvePushDelivery,
  systemNotificationTag,
  truncatePushText,
  type DashboardPushEvent,
} from "../utils/dashboardPushToast";
import { peekSystemNotifyRegistration } from "../sw-register";
import { brandMark } from "../context/branding";
import { publicUrl } from "../utils/publicUrl";
import styles from "./useDashboardPushToast.module.less";

const PING_INTERVAL_MS = 25_000;
const MAX_RETRY_MS = 15_000;

interface ApprovalRequiredFrame {
  type: "approval_required";
  agent_id: string;
  thread_id?: string;
  deep_link?: string;
}

interface ThreadUpdatedFrame {
  type: "thread.updated";
  agent_id: string;
  thread_id: string;
  turn_active?: boolean;
  unread_count?: number;
}

interface AppAccessRequestFrame {
  type: "app_access_request";
  request_id: string;
  agent_id: string;
  app_id?: string | null;
  app_name?: string;
  requester?: string;
  deep_link?: string;
}

interface AppAccessResolvedFrame {
  type: "app_access_resolved";
  request_id: string;
  agent_id: string;
  app_id?: string | null;
  app_name?: string;
  status: "approved" | "rejected";
  deep_link?: string;
}

function browserStorage(): Storage | null {
  try {
    const storage = window.localStorage;
    const probe = "octop-push-probe";
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

function notificationIcon(): string {
  return new URL(brandMark() ?? publicUrl("pwa-192.png"), window.location.href)
    .href;
}

function pushChatPath(parsed: DashboardPushEvent): string {
  return `/chat/${parsed.agent_id}/${parsed.thread_id}`;
}

function systemNotifyOptions(
  parsed: DashboardPushEvent,
): NotificationOptions & { renotify?: boolean } {
  return {
    body: truncatePushText(parsed.text),
    tag: systemNotificationTag(parsed.thread_id),
    icon: notificationIcon(),
    renotify: true,
    data: { path: pushChatPath(parsed) },
  };
}

function PushToastIcon({ agent }: { agent?: OctopAgent }) {
  const icon =
    agent?.icon_url || agent?.icon_name ? (
      <ExpertIcon
        iconUrl={agent.icon_url}
        iconName={agent.icon_name}
        size={16}
      />
    ) : (
      <Bell size={16} />
    );
  return (
    <span className={styles.icon}>
      <SharedAvatarMark {...incomingShareProps(agent)}>
        <ManagedAvatarMark runner={managedRunnerId(agent)}>
          {icon}
        </ManagedAvatarMark>
      </SharedAvatarMark>
    </span>
  );
}

/** Listen for dashboard text pushes and show a bottom-right toast. */
export function useDashboardPushToast(): void {
  const { notification } = App.useApp();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { refresh, agents } = useAgent();
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const notificationRef = useRef(notification);
  notificationRef.current = notification;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const tRef = useRef(t);
  tRef.current = t;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    const tabId = Math.random().toString(36).slice(2);
    let ws: WebSocket | null = null;

    const onNotifyOpen = (event: MessageEvent) => {
      const data = event.data as { type?: string; path?: string } | null;
      if (!data || data.type !== "octop-notify-open" || !data.path) return;
      window.focus();
      navigateRef.current(data.path);
    };
    navigator.serviceWorker?.addEventListener("message", onNotifyOpen);
    let closed = false;
    let retry = 0;
    let reconnectTimer: number | null = null;

    const clearReconnect = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (closed) return;
      clearReconnect();
      const delay = Math.min(1000 * 2 ** retry, MAX_RETRY_MS);
      retry += 1;
      reconnectTimer = window.setTimeout(connect, delay);
    };

    const pushTitle = (parsed: DashboardPushEvent) =>
      parsed.agent_name
        ? tRef.current("chat.pushToast.title", { name: parsed.agent_name })
        : tRef.current("chat.pushToast.titleFallback");

    const openToast = (
      parsed: DashboardPushEvent,
      extra: "enable" | "enabled" | "denied" | "none",
      noticeKey = `dash-push-${parsed.thread_id}-${Date.now()}`,
    ) => {
      const agent = agentsRef.current.find(
        (item) => item.agent_id === parsed.agent_id,
      );
      const accent = agent?.color?.trim() || "#6366f1";
      notificationRef.current.open({
        key: noticeKey,
        placement: "bottomRight",
        className: styles.notice,
        style: {
          ["--push-accent" as string]: accent,
        },
        message: (
          <span className={styles.header}>
            <PushToastIcon agent={agent} />
            <span className={styles.title}>{pushTitle(parsed)}</span>
          </span>
        ),
        description: (
          <>
            <span className={styles.body}>{truncatePushText(parsed.text)}</span>
            {extra === "enable" ? (
              <button
                type="button"
                className={styles.enable}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (typeof Notification === "undefined") return;
                  void Notification.requestPermission().then((result) => {
                    if (result === "granted") {
                      openToast(parsed, "enabled", noticeKey);
                    } else if (result === "denied") {
                      openToast(parsed, "denied", noticeKey);
                    }
                  });
                }}
              >
                {tRef.current("chat.pushToast.enableBackground")}
              </button>
            ) : null}
            {extra === "enabled" ? (
              <span
                className={`${styles.status} ${styles.statusEnabled}`}
                onClick={(event) => event.stopPropagation()}
              >
                {tRef.current("chat.pushToast.enabled")}
              </span>
            ) : null}
            {extra === "denied" ? (
              <span
                className={styles.status}
                onClick={(event) => event.stopPropagation()}
              >
                {tRef.current("chat.pushToast.denied")}
              </span>
            ) : null}
          </>
        ),
        duration: null,
        closable: true,
        onClick: () => {
          notificationRef.current.destroy(noticeKey);
          navigateRef.current(`/chat/${parsed.agent_id}/${parsed.thread_id}`);
        },
      });
    };

    const openConstructor = (parsed: DashboardPushEvent) => {
      if (typeof Notification === "undefined") return;
      try {
        const notice = new Notification(
          pushTitle(parsed),
          systemNotifyOptions(parsed),
        );
        notice.onclick = () => {
          window.focus();
          notice.close();
          navigateRef.current(pushChatPath(parsed));
        };
      } catch {
        // The in-page toast is already on screen.
      }
    };

    const openSystem = (parsed: DashboardPushEvent) => {
      const title = pushTitle(parsed);
      const options = systemNotifyOptions(parsed);
      // Chrome drops `new Notification()` while this tab is in the background.
      // showNotification() on the worker registration is the one it still displays.
      const ready = peekSystemNotifyRegistration();
      if (ready) {
        void ready.showNotification(title, options).catch(() => {
          openConstructor(parsed);
        });
        return;
      }
      if ("serviceWorker" in navigator) {
        void navigator.serviceWorker.ready
          .then((registration) => registration.showNotification(title, options))
          .catch(() => {
            openConstructor(parsed);
          });
        return;
      }
      openConstructor(parsed);
    };

    const rememberHandled = (key: string) => {
      const storage = browserStorage();
      if (storage) markPushHandled(storage, key);
    };

    const connect = () => {
      if (closed) return;
      const token = getAuthToken();
      if (!token) {
        scheduleReconnect();
        return;
      }
      let socket: WebSocket;
      try {
        socket = new WebSocket(buildDashboardNotifyWsUrl());
      } catch {
        scheduleReconnect();
        return;
      }
      if (ws && ws !== socket) {
        const prev = ws;
        ws = null;
        try {
          prev.close();
        } catch {
          // ignore
        }
      }
      ws = socket;
      socket.onopen = () => {
        retry = 0;
      };
      socket.onmessage = (event) => {
        let raw: unknown;
        try {
          raw = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (
          raw &&
          typeof raw === "object" &&
          (raw as { type?: string }).type === "pong"
        ) {
          return;
        }
        const turnEnded = parseTurnEndedFrame(raw);
        if (turnEnded) {
          emitSessionEvent({
            kind: "turnSettled",
            sessionId: turnEnded.thread_id,
            ...(turnEnded.agent_id ? { agentId: turnEnded.agent_id } : {}),
            ...(turnEnded.last_turn && turnEnded.last_turn.status !== "running"
              ? { lastTurn: turnEnded.last_turn }
              : {}),
          });
          return;
        }
        const frame = raw as Partial<
          | ApprovalRequiredFrame
          | ThreadUpdatedFrame
          | AppAccessRequestFrame
          | AppAccessResolvedFrame
        >;
        if (frame?.type === "app_access_request") {
          showAccessRequestToast(frame as AppAccessRequestFrame);
          return;
        }
        if (frame?.type === "app_access_resolved") {
          showAccessResolvedToast(frame as AppAccessResolvedFrame);
          return;
        }
        if (frame?.type === "approval_required") {
          showApprovalToast(frame as ApprovalRequiredFrame);
          return;
        }
        if (frame?.type === "thread.updated") {
          const updated = frame as ThreadUpdatedFrame;
          const threadId = String(updated.thread_id || "").trim();
          if (!threadId) return;
          if (updated.turn_active) {
            // Keep the optimistic Web bubble intact while the turn is running;
            // refresh only the sidebar's active/unread state.
            emitSessionEvent({
              kind: "sessionsChanged",
              sessionId: "",
              agentId: updated.agent_id,
            });
            return;
          }
          void refreshRef.current({ silent: true });
          // The chat socket's turn.ended frame may still be in flight on another
          // WebSocket; force the stale marker so an open thread refetches even if
          // its local streaming flag has not cleared yet.
          invalidateHistory(threadId, { force: true });
          emitSessionEvent({
            kind: "sessionsChanged",
            sessionId: threadId,
            agentId: updated.agent_id,
          });
          return;
        }
        const parsed = parseDashboardPushFrame(raw);
        if (!parsed) return;
        void refreshRef.current({ silent: true });
        // A proactive run wrote to this thread outside the chat socket. Stale it
        // here (not in the chat page listener) so the cached page is dropped
        // even when the push lands while another route is open.
        invalidateHistory(parsed.thread_id);
        // Refresh the sidebar and the open thread's history without a reload.
        emitSessionEvent({
          kind: "sessionsChanged",
          sessionId: parsed.thread_id,
          agentId: parsed.agent_id,
        });
        const permission = readSystemNotifyPermission(
          window.isSecureContext,
          typeof Notification === "undefined" ? undefined : Notification,
        );
        const delivery = resolvePushDelivery({
          permission,
          visible: document.visibilityState === "visible",
        });
        const dedupeKey = pushDedupeKey(parsed);
        // The card stays either way, so coming back still has something to open.
        openToast(parsed, delivery.offerEnable ? "enable" : "none");
        if (document.visibilityState === "visible") {
          rememberHandled(dedupeKey);
          return;
        }
        if (!delivery.system) return;
        // Raise the OS notification in this turn. A timer would be deferred
        // until the background tab is focused, and by then we would skip it.
        if (!claimSystemPush(browserStorage(), dedupeKey, tabId)) return;
        openSystem(parsed);
      };
      socket.onclose = () => {
        if (ws !== socket) return;
        ws = null;
        if (!closed) scheduleReconnect();
      };
    };

    connect();
    const pingTimer = window.setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          // ignore
        }
      }
    }, PING_INTERVAL_MS);

    return () => {
      closed = true;
      navigator.serviceWorker?.removeEventListener("message", onNotifyOpen);
      clearReconnect();
      window.clearInterval(pingTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  async function resolveAccessRequest(
    frame: AppAccessRequestFrame,
    approve: boolean,
  ) {
    const noticeKey = `access-request-${frame.request_id}`;
    try {
      const updated = approve
        ? await appsApi.approveAccessRequest(frame.request_id)
        : await appsApi.rejectAccessRequest(frame.request_id);
      notificationRef.current.destroy(noticeKey);
      if (approve && updated.status === "pending") {
        message.info(
          tRef.current(
            "apps.accessRequests.partiallyApproved",
            "Your part is done; waiting for the other owner.",
          ),
        );
      } else {
        message.success(
          tRef.current(
            approve
              ? "apps.accessRequests.approved"
              : "apps.accessRequests.rejected",
            approve ? "Access approved" : "Access rejected",
          ),
        );
      }
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          tRef.current(
            "apps.accessRequests.failed",
            "Could not resolve the request",
          ),
          tRef.current,
        ),
      );
    }
  }

  function showAccessRequestToast(frame: AppAccessRequestFrame) {
    if (!frame.request_id) return;
    const noticeKey = `access-request-${frame.request_id}`;
    const detail = [frame.requester, frame.app_name || frame.app_id]
      .filter(Boolean)
      .join(" → ");
    notificationRef.current.open({
      key: noticeKey,
      placement: "bottomRight",
      className: styles.notice,
      message: (
        <span className={styles.header}>
          <PushToastIcon />
          <span className={styles.title}>
            {tRef.current("apps.desktop.accessRequestTitle")}
          </span>
        </span>
      ),
      description: (
        <div>
          <div className={styles.body}>{detail}</div>
          <Space size={8} style={{ marginTop: 8 }}>
            <Button
              size="small"
              type="primary"
              onClick={(event) => {
                event.stopPropagation();
                void resolveAccessRequest(frame, true);
              }}
            >
              {tRef.current("apps.accessRequests.approve", "Approve")}
            </Button>
            <Button
              size="small"
              onClick={(event) => {
                event.stopPropagation();
                void resolveAccessRequest(frame, false);
              }}
            >
              {tRef.current("apps.accessRequests.reject", "Reject")}
            </Button>
          </Space>
        </div>
      ),
      duration: null,
      closable: true,
      onClick: () => {
        notificationRef.current.destroy(noticeKey);
        // The server omits deep_link for owners who cannot open the app page
        // (for example an expert owner without an app ACL).
        if (frame.deep_link) navigateRef.current(frame.deep_link);
      },
    });
  }

  function showAccessResolvedToast(frame: AppAccessResolvedFrame) {
    if (!frame.request_id) return;
    const noticeKey = `access-resolved-${frame.request_id}`;
    const name = frame.app_name || frame.app_id || "";
    const approved = frame.status === "approved";
    notificationRef.current.open({
      key: noticeKey,
      placement: "bottomRight",
      className: styles.notice,
      message: (
        <span className={styles.header}>
          <PushToastIcon />
          <span className={styles.title}>
            {tRef.current("apps.desktop.accessResolvedTitle")}
          </span>
        </span>
      ),
      description: (
        <span className={styles.body}>
          {tRef.current(
            approved
              ? "apps.desktop.accessApproved"
              : "apps.desktop.accessRejected",
            { name },
          )}
        </span>
      ),
      duration: 8,
      closable: true,
      onClick: () => {
        notificationRef.current.destroy(noticeKey);
        const path =
          frame.deep_link ||
          (frame.app_id ? `/miniapps/${encodeURIComponent(frame.app_id)}` : "");
        if (path) navigateRef.current(path);
      },
    });
  }

  function showApprovalToast(frame: ApprovalRequiredFrame) {
    const agent = agentsRef.current.find((a) => a.agent_id === frame.agent_id);
    const accent = agent?.color?.trim() || "#6366f1";
    const title = agent?.name
      ? tRef.current("teams.approvalToast.title", { name: agent.name })
      : tRef.current("teams.approvalToast.titleFallback");
    const noticeKey = `approval-${frame.agent_id}-${Date.now()}`;
    notificationRef.current.open({
      key: noticeKey,
      placement: "bottomRight",
      className: styles.notice,
      style: {
        ["--push-accent" as string]: accent,
      },
      message: (
        <span className={styles.header}>
          <PushToastIcon agent={agent} />
          <span className={styles.title}>{title}</span>
        </span>
      ),
      description: (
        <span className={styles.body}>
          {tRef.current("teams.approvalToast.description")}
        </span>
      ),
      duration: null,
      closable: true,
      onClick: () => {
        notificationRef.current.destroy(noticeKey);
        navigateRef.current(
          frame.deep_link || `/chat/${frame.agent_id}/${frame.thread_id ?? ""}`,
        );
      },
    });
  }
}
