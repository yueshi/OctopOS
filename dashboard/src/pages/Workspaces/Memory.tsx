import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Table,
  Tag,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { Download, Eraser, Plus, RefreshCw, Trash2 } from "lucide-react";
import PageShell from "../../layouts/PageShell";
import { message } from "@/utils/antdMessage";
import { useWorkspace } from "../../context/WorkspaceContext";
import {
  workspaceMemoryApi,
  type WorkspaceMemoryEntry,
  type WorkspaceMemoryStatus,
} from "../../api/modules/workspaceMemory";
import { apiErrorMessage } from "../../utils/apiError";

const REVIEW_OPTIONS: WorkspaceMemoryStatus[] = [
  "active",
  "needs_review",
  "deprecated",
];

export default function WorkspaceMemoryPage() {
  const { t } = useTranslation();
  const { currentWorkspace } = useWorkspace();
  const [entries, setEntries] = useState<WorkspaceMemoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<WorkspaceMemoryStatus | null>("active");
  const [addOpen, setAddOpen] = useState(false);
  const [addContent, setAddContent] = useState("");
  const [addSummary, setAddSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupDays, setCleanupDays] = useState(90);
  const [cleanupStatuses, setCleanupStatuses] = useState<
    WorkspaceMemoryStatus[]
  >(["deprecated"]);
  const [cleanupCandidates, setCleanupCandidates] = useState<number | null>(
    null,
  );

  const teamWorkspace = useMemo(
    () => (currentWorkspace?.kind === "team" ? currentWorkspace : null),
    [currentWorkspace],
  );
  const role = teamWorkspace?.role ?? null;
  const canWrite = role === "owner" || role === "admin" || role === "member";
  const canManage = role === "owner" || role === "admin";
  const readOnly = teamWorkspace?.status === "archived";

  const load = useCallback(async () => {
    if (!teamWorkspace) {
      setEntries([]);
      return;
    }
    setLoading(true);
    try {
      const result = await workspaceMemoryApi.list(teamWorkspace.workspace_id, {
        query: query.trim() || undefined,
        status,
        limit: 100,
      });
      setEntries(result.entries);
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.memoryLoadFailed"), t));
    } finally {
      setLoading(false);
    }
  }, [query, status, t, teamWorkspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = useCallback(async () => {
    if (!teamWorkspace || !addContent.trim()) return;
    setSaving(true);
    try {
      await workspaceMemoryApi.add(teamWorkspace.workspace_id, {
        content: addContent.trim(),
        summary: addSummary.trim(),
      });
      setAddOpen(false);
      setAddContent("");
      setAddSummary("");
      await load();
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.memorySaveFailed"), t));
    } finally {
      setSaving(false);
    }
  }, [addContent, addSummary, load, t, teamWorkspace]);

  const remove = useCallback(
    async (entry: WorkspaceMemoryEntry) => {
      if (!teamWorkspace) return;
      try {
        await workspaceMemoryApi.remove(
          teamWorkspace.workspace_id,
          entry.entry_id,
        );
        await load();
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaces.memoryDeleteFailed"), t),
        );
      }
    },
    [load, t, teamWorkspace],
  );

  const review = useCallback(
    async (entry: WorkspaceMemoryEntry, next: WorkspaceMemoryStatus) => {
      if (!teamWorkspace) return;
      try {
        await workspaceMemoryApi.review(
          teamWorkspace.workspace_id,
          entry.entry_id,
          next as "active" | "needs_review" | "deprecated",
        );
        await load();
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaces.memoryReviewFailed"), t),
        );
      }
    },
    [load, t, teamWorkspace],
  );

  const reindex = useCallback(async () => {
    if (!teamWorkspace) return;
    try {
      const result = await workspaceMemoryApi.reindex(
        teamWorkspace.workspace_id,
      );
      message.success(
        t("workspaces.memoryReindexed", { count: result.indexed }),
      );
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("workspaces.memoryReindexFailed"), t),
      );
    }
  }, [t, teamWorkspace]);

  const exportMemory = useCallback(async () => {
    if (!teamWorkspace) return;
    try {
      const exported = await workspaceMemoryApi.exportEntries(
        teamWorkspace.workspace_id,
        status ?? undefined,
      );
      const blob = new Blob([JSON.stringify(exported, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `workspace-memory-${teamWorkspace.workspace_id}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("workspaces.memoryExportFailed"), t),
      );
    }
  }, [status, t, teamWorkspace]);

  const previewCleanup = useCallback(async () => {
    if (!teamWorkspace) return;
    try {
      const result = await workspaceMemoryApi.cleanup(
        teamWorkspace.workspace_id,
        {
          older_than_days: cleanupDays,
          statuses: cleanupStatuses,
          dry_run: true,
        },
      );
      setCleanupCandidates(result.candidates ?? 0);
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("workspaces.memoryCleanupFailed"), t),
      );
    }
  }, [cleanupDays, cleanupStatuses, t, teamWorkspace]);

  const runCleanup = useCallback(async () => {
    if (!teamWorkspace) return;
    try {
      const result = await workspaceMemoryApi.cleanup(
        teamWorkspace.workspace_id,
        {
          older_than_days: cleanupDays,
          statuses: cleanupStatuses,
          dry_run: false,
        },
      );
      setCleanupOpen(false);
      setCleanupCandidates(null);
      await load();
      message.success(
        t("workspaces.memoryCleanupDone", { count: result.deleted ?? 0 }),
      );
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("workspaces.memoryCleanupFailed"), t),
      );
    }
  }, [cleanupDays, cleanupStatuses, load, t, teamWorkspace]);

  const columns: ColumnsType<WorkspaceMemoryEntry> = [
    {
      title: t("workspaces.memoryContent"),
      dataIndex: "content",
      render: (content: string, entry) => (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ whiteSpace: "pre-wrap" }}>{content}</span>
          <span style={{ fontSize: 12, opacity: 0.65 }}>{entry.summary}</span>
        </div>
      ),
    },
    {
      title: t("workspaces.memorySource"),
      dataIndex: "source_kind",
      width: 110,
    },
    {
      title: t("workspaces.status"),
      dataIndex: "status",
      width: 150,
      render: (value: WorkspaceMemoryStatus, entry) =>
        canManage && !readOnly ? (
          <Select
            size="small"
            value={value}
            options={REVIEW_OPTIONS.map((item) => ({
              value: item,
              label: t(`workspaces.memoryStatus.${item}`),
            }))}
            onChange={(next) => void review(entry, next)}
          />
        ) : (
          <Tag>{t(`workspaces.memoryStatus.${value}`)}</Tag>
        ),
    },
    {
      title: "",
      width: 110,
      render: (_value, entry) => (
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          {entry.pii ? <Tag color="orange">PII</Tag> : null}
          {canWrite && !readOnly ? (
            <Popconfirm
              title={t("workspaces.memoryDeleteConfirm")}
              onConfirm={() => void remove(entry)}
            >
              <Button
                size="small"
                danger
                type="text"
                icon={<Trash2 size={14} />}
                aria-label={t("common.delete")}
              />
            </Popconfirm>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <PageShell
      title={t("workspaces.memoryTitle")}
      subtitle={t("workspaces.memorySubtitle")}
    >
      {!teamWorkspace ? (
        <div style={{ padding: 24 }}>{t("workspaces.personalNotice")}</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Input
              value={query}
              placeholder={t("workspaces.memorySearchPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
              onPressEnter={() => void load()}
              style={{ maxWidth: 360 }}
            />
            <Select
              allowClear
              value={status ?? undefined}
              placeholder={t("workspaces.status")}
              options={REVIEW_OPTIONS.map((item) => ({
                value: item,
                label: t(`workspaces.memoryStatus.${item}`),
              }))}
              onChange={(value) =>
                setStatus((value as WorkspaceMemoryStatus) ?? null)
              }
              style={{ width: 160 }}
            />
            <Button icon={<RefreshCw size={14} />} onClick={() => void load()}>
              {t("workspaces.memorySearch")}
            </Button>
            <div style={{ flex: 1 }} />
            <Button
              icon={<Download size={14} />}
              onClick={() => void exportMemory()}
            >
              {t("workspaces.memoryExport")}
            </Button>
            {canManage ? (
              <>
                <Button onClick={() => void reindex()}>
                  {t("workspaces.memoryReindex")}
                </Button>
                <Button
                  icon={<Eraser size={14} />}
                  disabled={readOnly}
                  onClick={() => {
                    setCleanupCandidates(null);
                    setCleanupOpen(true);
                  }}
                >
                  {t("workspaces.memoryCleanup")}
                </Button>
              </>
            ) : null}
            {canWrite && !readOnly ? (
              <Button
                type="primary"
                icon={<Plus size={14} />}
                onClick={() => setAddOpen(true)}
              >
                {t("workspaces.memoryAdd")}
              </Button>
            ) : null}
          </div>
          <Table
            rowKey="entry_id"
            size="small"
            loading={loading}
            columns={columns}
            dataSource={entries}
            pagination={false}
          />
        </div>
      )}

      <Modal
        open={addOpen}
        title={t("workspaces.memoryAdd")}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        confirmLoading={saving}
        onOk={() => void add()}
        onCancel={() => setAddOpen(false)}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Input
            value={addSummary}
            placeholder={t("workspaces.memorySummaryPlaceholder")}
            onChange={(event) => setAddSummary(event.target.value)}
          />
          <Input.TextArea
            value={addContent}
            placeholder={t("workspaces.memoryContentPlaceholder")}
            autoSize={{ minRows: 6, maxRows: 18 }}
            onChange={(event) => setAddContent(event.target.value)}
          />
        </div>
      </Modal>

      <Modal
        open={cleanupOpen}
        title={t("workspaces.memoryCleanup")}
        okText={
          cleanupCandidates === null
            ? t("workspaces.memoryCleanupPreview")
            : t("workspaces.memoryCleanupRun")
        }
        cancelText={t("common.cancel")}
        onOk={() =>
          void (cleanupCandidates === null ? previewCleanup() : runCleanup())
        }
        onCancel={() => setCleanupOpen(false)}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>{t("workspaces.memoryCleanupHint")}</div>
          <InputNumber
            min={1}
            max={3650}
            value={cleanupDays}
            addonAfter={t("workspaces.memoryCleanupDays")}
            onChange={(value) => setCleanupDays(value ?? 90)}
          />
          <Select
            mode="multiple"
            value={cleanupStatuses}
            options={REVIEW_OPTIONS.map((item) => ({
              value: item,
              label: t(`workspaces.memoryStatus.${item}`),
            }))}
            onChange={(values) =>
              setCleanupStatuses(values as WorkspaceMemoryStatus[])
            }
          />
          {cleanupCandidates !== null ? (
            <div>
              {t("workspaces.memoryCleanupCandidates", {
                count: cleanupCandidates,
              })}
            </div>
          ) : null}
        </div>
      </Modal>
    </PageShell>
  );
}
