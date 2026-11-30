import { Dropdown } from "antd";
import {
  Brain,
  Building2,
  ChevronsUpDown,
  Database,
  FolderOpen,
  LayoutGrid,
  MessageSquare,
  Settings2,
  UserRound,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useWorkspace } from "../context/WorkspaceContext";
import type { Workspace } from "../api/modules/workspaces";

const MANAGE_KEY = "__manage__";
const FILES_KEY = "__files__";
const THREADS_KEY = "__threads__";
const BOARDS_KEY = "__boards__";
const MEMORY_KEY = "__memory__";
const DATA_KEY = "__data__";

function workspaceLabel(workspace: Workspace, personalLabel: string): string {
  if (workspace.kind === "personal") return personalLabel;
  return workspace.name || workspace.workspace_id;
}

export default function WorkspaceSwitcher({
  collapsed = false,
}: {
  collapsed?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { workspaces, currentWorkspace, selectWorkspace } = useWorkspace();
  const personalLabel = t("workspaces.personalSpace", "个人空间");

  if (collapsed || workspaces.length === 0 || !currentWorkspace) {
    return null;
  }

  const items = [
    ...workspaces.map((workspace) => ({
      key: workspace.workspace_id,
      icon:
        workspace.kind === "personal" ? (
          <UserRound size={14} strokeWidth={1.8} />
        ) : (
          <Building2 size={14} strokeWidth={1.8} />
        ),
      label: workspaceLabel(workspace, personalLabel),
    })),
    { type: "divider" as const },
    ...(currentWorkspace.kind === "team"
      ? [
          {
            key: FILES_KEY,
            icon: <FolderOpen size={14} strokeWidth={1.8} />,
            label: t("workspaceFiles.title", "共享文件"),
          },
          {
            key: THREADS_KEY,
            icon: <MessageSquare size={14} strokeWidth={1.8} />,
            label: t("workspaces.sharedThreadsTitle", "共享会话"),
          },
          {
            key: BOARDS_KEY,
            icon: <LayoutGrid size={14} strokeWidth={1.8} />,
            label: t("workspaces.boardsTitle", "共享看板"),
          },
          {
            key: MEMORY_KEY,
            icon: <Brain size={14} strokeWidth={1.8} />,
            label: t("workspaces.memoryTitle", "空间记忆"),
          },
          {
            key: DATA_KEY,
            icon: <Database size={14} strokeWidth={1.8} />,
            label: t("dataCenter.title", "数据基座"),
          },
        ]
      : []),
    {
      key: MANAGE_KEY,
      icon: <Settings2 size={14} strokeWidth={1.8} />,
      label: t("workspaces.manageMembers", "成员与设置"),
    },
  ];

  const label = workspaceLabel(currentWorkspace, personalLabel);

  return (
    <div style={{ padding: "6px 10px 10px" }}>
      <Dropdown
        trigger={["click"]}
        menu={{
          items,
          selectedKeys: [currentWorkspace.workspace_id],
          onClick: ({ key }) => {
            if (key === MANAGE_KEY) {
              navigate("/workspaces");
              return;
            }
            if (key === FILES_KEY) {
              navigate("/workspace-files");
              return;
            }
            if (key === THREADS_KEY) {
              navigate("/workspace-threads");
              return;
            }
            if (key === BOARDS_KEY) {
              navigate("/workspace-boards");
              return;
            }
            if (key === MEMORY_KEY) {
              navigate("/workspace-memory");
              return;
            }
            if (key === DATA_KEY) {
              navigate("/data-center");
              return;
            }
            selectWorkspace(key);
          },
        }}
      >
        <button
          type="button"
          aria-label={t("workspaces.switchWorkspace", "切换工作区")}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            border: "1px solid var(--fn-sidebar-border)",
            borderRadius: "var(--fn-radius-md)",
            background: "transparent",
            color: "var(--fn-text-primary)",
            cursor: "pointer",
            minWidth: 0,
          }}
        >
          <span
            style={{
              width: 24,
              height: 24,
              borderRadius: 6,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              background: "var(--fn-surface-subtle)",
              flexShrink: 0,
            }}
          >
            {currentWorkspace.kind === "personal" ? (
              <UserRound size={14} strokeWidth={1.8} />
            ) : (
              <Building2 size={14} strokeWidth={1.8} />
            )}
          </span>
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              textAlign: "left",
              fontSize: 13,
            }}
          >
            {label}
          </span>
          <ChevronsUpDown size={14} strokeWidth={1.8} />
        </button>
      </Dropdown>
    </div>
  );
}
