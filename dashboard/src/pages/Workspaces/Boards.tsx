import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Button, Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { LayoutGrid } from "lucide-react";
import PageShell from "../../layouts/PageShell";
import { message } from "@/utils/antdMessage";
import { useWorkspace } from "../../context/WorkspaceContext";
import { boardsApi, type BoardDetail } from "../../api/modules/boards";
import { apiErrorMessage } from "../../utils/apiError";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";

export default function WorkspaceBoardsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timeZone = useServerTimezone();
  const { currentWorkspace } = useWorkspace();
  const [rows, setRows] = useState<BoardDetail[]>([]);
  const [loading, setLoading] = useState(false);

  const teamWorkspace = useMemo(
    () => (currentWorkspace?.kind === "team" ? currentWorkspace : null),
    [currentWorkspace],
  );

  const load = useCallback(async () => {
    if (!teamWorkspace) {
      setRows([]);
      return;
    }
    setLoading(true);
    try {
      setRows(await boardsApi.workspaceBoards(teamWorkspace.workspace_id));
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.boardsLoadFailed"), t));
    } finally {
      setLoading(false);
    }
  }, [teamWorkspace, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openBoard = useCallback(
    (board: BoardDetail) => {
      navigate(`/apps/boards/${encodeURIComponent(board.board_id)}/view`, {
        state: { backTo: "/workspace-boards" },
      });
    },
    [navigate],
  );

  const columns: ColumnsType<BoardDetail> = [
    {
      title: t("workspaces.boardsName"),
      dataIndex: "name",
      render: (name: string, board) => (
        <button
          type="button"
          onClick={() => openBoard(board)}
          style={{
            border: "none",
            background: "transparent",
            padding: 0,
            cursor: "pointer",
            color: "var(--fn-text-primary)",
          }}
        >
          {name}
        </button>
      ),
    },
    {
      title: t("workspaces.boardsDescription"),
      dataIndex: "description",
      ellipsis: true,
    },
    {
      title: t("workspaces.boardsTiles"),
      dataIndex: "item_count",
      width: 110,
    },
    {
      title: t("workspaces.sharedAt"),
      dataIndex: "shared_at",
      width: 170,
      render: (value: number | null) =>
        value ? formatServerDateTime(value, timeZone) : "—",
    },
    {
      title: t("workspaces.lastActive"),
      dataIndex: "updated_at",
      width: 170,
      render: (value: number) => formatServerDateTime(value, timeZone),
    },
    {
      title: "",
      width: 100,
      render: (_value, board) => (
        <Button
          size="small"
          icon={<LayoutGrid size={14} />}
          onClick={() => openBoard(board)}
        >
          {t("workspaces.readOnlyOpen")}
        </Button>
      ),
    },
  ];

  return (
    <PageShell
      title={t("workspaces.boardsTitle")}
      subtitle={t("workspaces.boardsSubtitle")}
    >
      {!teamWorkspace ? (
        <div style={{ padding: 24 }}>{t("workspaces.personalNotice")}</div>
      ) : (
        <Table
          rowKey="board_id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={false}
        />
      )}
    </PageShell>
  );
}
