import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Button, Drawer, Spin, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { GitFork } from "lucide-react";
import PageShell from "../../layouts/PageShell";
import { message } from "@/utils/antdMessage";
import { useWorkspace } from "../../context/WorkspaceContext";
import { workspacesApi, type SharedThread } from "../../api/modules/workspaces";
import {
  octopThreadsApi,
  type OctopThreadHistory,
} from "../../api/modules/octopThreads";
import { apiErrorMessage } from "../../utils/apiError";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as Record<string, unknown>;
    const type = String(item.type || "");
    if (type === "text") parts.push(String(item.text || ""));
    else if (type === "tool_use") parts.push(`🔧 ${String(item.name || "")}`);
    else if (type === "tool_result")
      parts.push(`↩ ${String(item.name || "")}`);
  }
  return parts.join("\n").trim();
}

export default function SharedThreadsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timeZone = useServerTimezone();
  const { currentWorkspace } = useWorkspace();
  const [rows, setRows] = useState<SharedThread[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState<SharedThread | null>(null);
  const [history, setHistory] = useState<OctopThreadHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [forking, setForking] = useState(false);

  const teamWorkspace = useMemo(
    () => (currentWorkspace?.kind === "team" ? currentWorkspace : null),
    [currentWorkspace],
  );
  const canFork =
    teamWorkspace?.role === "owner" ||
    teamWorkspace?.role === "admin" ||
    teamWorkspace?.role === "member";

  const load = useCallback(async () => {
    if (!teamWorkspace) {
      setRows([]);
      return;
    }
    setLoading(true);
    try {
      setRows(await workspacesApi.sharedThreads(teamWorkspace.workspace_id));
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("workspaces.sharedThreadsLoadFailed"), t),
      );
    } finally {
      setLoading(false);
    }
  }, [teamWorkspace, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openThread = useCallback(
    async (thread: SharedThread) => {
      setActive(thread);
      setHistory(null);
      setHistoryLoading(true);
      try {
        setHistory(
          await octopThreadsApi.history(thread.agent_id, thread.thread_id),
        );
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaces.sharedThreadLoadFailed"), t),
        );
      } finally {
        setHistoryLoading(false);
      }
    },
    [t],
  );

  const joinThread = useCallback(
    async (thread: SharedThread) => {
      try {
        await octopThreadsApi.rebind(thread.agent_id, thread.thread_id);
        navigate(`/chat/${thread.agent_id}/${thread.thread_id}`);
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaces.sharedThreadJoinFailed"), t),
        );
      }
    },
    [navigate, t],
  );

  const fork = useCallback(async () => {
    if (!active) return;
    setForking(true);
    try {
      const created = await octopThreadsApi.fork(
        active.agent_id,
        active.thread_id,
        { assistant_turns_from_end: 1 },
      );
      setActive(null);
      navigate(`/chat/${active.agent_id}/${created.thread_id}`);
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("workspaces.sharedThreadForkFailed"), t),
      );
    } finally {
      setForking(false);
    }
  }, [active, navigate, t]);

  const columns: ColumnsType<SharedThread> = [
    {
      title: t("workspaces.sharedThreadTitle"),
      dataIndex: "title",
      render: (title: string | null, thread) => (
        <button
          type="button"
          onClick={() => void openThread(thread)}
          style={{
            border: "none",
            background: "transparent",
            padding: 0,
            cursor: "pointer",
            color: "var(--fn-text-primary)",
          }}
        >
          {title || t("chat.newChat")}
        </button>
      ),
    },
    {
      title: t("workspaces.agent"),
      dataIndex: "agent_name",
      width: 180,
    },
    {
      title: t("workspaces.sharedBy"),
      dataIndex: "owner_username",
      width: 160,
    },
    {
      title: t("workspaces.lastActive"),
      dataIndex: "last_active",
      width: 160,
      render: (value: number) => formatServerDateTime(value, timeZone),
    },
    {
      title: "",
      width: 170,
      render: (_value, thread) => (
        <div style={{ display: "flex", gap: 6 }}>
          <Button size="small" onClick={() => void openThread(thread)}>
            {t("workspaces.readOnlyOpen")}
          </Button>
          {thread.can_post ? (
            <Button
              size="small"
              type="primary"
              onClick={() => void joinThread(thread)}
            >
              {t("workspaces.sharedThreadJoin")}
            </Button>
          ) : (
            <Tag>{t("workspaces.readOnly")}</Tag>
          )}
        </div>
      ),
    },
  ];

  return (
    <PageShell
      title={t("workspaces.sharedThreadsTitle")}
      subtitle={t("workspaces.sharedThreadsSubtitle")}
    >
      {!teamWorkspace ? (
        <div style={{ padding: 24 }}>{t("workspaces.personalNotice")}</div>
      ) : (
        <Table
          rowKey="thread_id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={false}
        />
      )}

      <Drawer
        open={active !== null}
        width={720}
        title={active?.title || t("chat.newChat")}
        onClose={() => setActive(null)}
        extra={
          canFork ? (
            <Button
              type="primary"
              icon={<GitFork size={14} />}
              loading={forking}
              onClick={() => void fork()}
            >
              {t("chat.fork")}
            </Button>
          ) : (
            <Tag>{t("workspaces.readOnly")}</Tag>
          )
        }
      >
        {historyLoading ? (
          <Spin />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {(history?.messages ?? []).map((entry, index) => {
              const text = contentText(entry.content);
              if (!text) return null;
              return (
                <div
                  key={entry.id || index}
                  style={{
                    border: "1px solid var(--fn-border)",
                    borderRadius: 8,
                    padding: 10,
                    whiteSpace: "pre-wrap",
                  }}
                >
                  <div style={{ fontSize: 12, opacity: 0.6, marginBottom: 4 }}>
                    {entry.role}
                  </div>
                  {text}
                </div>
              );
            })}
          </div>
        )}
      </Drawer>
    </PageShell>
  );
}
