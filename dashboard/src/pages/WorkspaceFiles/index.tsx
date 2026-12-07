import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  Download,
  FileText,
  Folder,
  History,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Button,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Table,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import PageShell from "../../layouts/PageShell";
import { message } from "@/utils/antdMessage";
import { useWorkspace } from "../../context/WorkspaceContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import {
  workspaceFilesApi,
  type WorkspaceFileEntry,
  type WorkspaceFileVersion,
  type WorkspacePathAclRole,
  type WorkspacePathAclRule,
} from "../../api/modules/workspaceFiles";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";

function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "." : path.slice(0, index);
}

function joinPath(dir: string, name: string): string {
  return dir === "." ? name : `${dir}/${name}`;
}

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "csv",
  "json",
  "yaml",
  "yml",
  "html",
  "htm",
  "js",
  "ts",
  "tsx",
  "css",
  "xml",
  "log",
  "ini",
  "toml",
]);

function isEditable(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return true;
  return TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export default function WorkspaceFilesPage() {
  const { t } = useTranslation();
  const { currentWorkspace, workspaces } = useWorkspace();
  const currentUser = useCurrentUser();
  const timeZone = useServerTimezone();
  const [cwd, setCwd] = useState(".");
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [edit, setEdit] = useState<{
    entry: WorkspaceFileEntry | null;
    content: string;
  } | null>(null);
  const [rename, setRename] = useState<{
    entry: WorkspaceFileEntry;
    destination: string;
  } | null>(null);
  const [history, setHistory] = useState<{
    entry: WorkspaceFileEntry;
    rows: WorkspaceFileVersion[];
    loading: boolean;
  } | null>(null);
  const [acl, setAcl] = useState<{
    rules: WorkspacePathAclRule[];
    loading: boolean;
    path: string;
    readRole: WorkspacePathAclRole;
    writeRole: WorkspacePathAclRole;
  } | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const teamWorkspace = useMemo(
    () =>
      workspaces.find(
        (workspace) =>
          workspace.workspace_id === currentWorkspace?.workspace_id &&
          workspace.kind === "team",
      ) ?? null,
    [currentWorkspace, workspaces],
  );
  const readOnly = teamWorkspace?.status === "archived";
  const isManager =
    currentWorkspace?.role === "owner" ||
    currentWorkspace?.role === "admin" ||
    currentUser?.role === "admin";

  const load = useCallback(
    async (path = cwd) => {
      if (!teamWorkspace) {
        setEntries([]);
        return;
      }
      setLoading(true);
      try {
        setEntries(
          await workspaceFilesApi.list(teamWorkspace.workspace_id, path),
        );
      } catch (err) {
        message.error(apiErrorMessage(err, t("workspaceFiles.loadFailed"), t));
      } finally {
        setLoading(false);
      }
    },
    [cwd, teamWorkspace, t],
  );

  useEffect(() => {
    void load(cwd);
  }, [cwd, load]);

  const download = useCallback(
    async (entry: WorkspaceFileEntry) => {
      if (!teamWorkspace) return;
      try {
        const blob = await workspaceFilesApi.read(
          teamWorkspace.workspace_id,
          entry.path,
        );
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = entry.name;
        link.click();
        URL.revokeObjectURL(url);
      } catch (err) {
        message.error(apiErrorMessage(err, t("workspaceFiles.readFailed"), t));
      }
    },
    [t, teamWorkspace],
  );

  const openEntry = useCallback(
    async (entry: WorkspaceFileEntry) => {
      if (!teamWorkspace) return;
      if (entry.kind === "dir") {
        setCwd(entry.path);
        return;
      }
      if (!isEditable(entry.name)) {
        await download(entry);
        return;
      }
      try {
        const blob = await workspaceFilesApi.read(
          teamWorkspace.workspace_id,
          entry.path,
        );
        setEdit({ entry, content: await blob.text() });
      } catch (err) {
        message.error(apiErrorMessage(err, t("workspaceFiles.readFailed"), t));
      }
    },
    [download, teamWorkspace, t],
  );

  const saveEdit = useCallback(async () => {
    if (!teamWorkspace || !edit) return;
    try {
      await workspaceFilesApi.write(
        teamWorkspace.workspace_id,
        edit.entry?.path ?? "",
        edit.content,
        edit.entry?.version,
      );
      setEdit(null);
      await load();
      message.success(t("workspaceFiles.saved"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaceFiles.saveFailed"), t));
      await load();
    }
  }, [edit, load, t, teamWorkspace]);

  const createFile = useCallback(async () => {
    if (!teamWorkspace) return;
    setEdit({ entry: null, content: "" });
  }, [teamWorkspace]);

  const saveNewFile = useCallback(async () => {
    if (!teamWorkspace || !edit || edit.entry !== null) return;
    const name = window.prompt(t("workspaceFiles.newFileName"));
    if (!name?.trim()) return;
    try {
      await workspaceFilesApi.write(
        teamWorkspace.workspace_id,
        joinPath(cwd, name.trim()),
        edit.content,
      );
      setEdit(null);
      await load();
      message.success(t("workspaceFiles.saved"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaceFiles.saveFailed"), t));
    }
  }, [cwd, edit, load, t, teamWorkspace]);

  const upload = useCallback(
    async (file: File) => {
      if (!teamWorkspace) return;
      try {
        await workspaceFilesApi.write(
          teamWorkspace.workspace_id,
          joinPath(cwd, file.name),
          file,
        );
        await load();
        message.success(t("workspaceFiles.uploaded"));
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaceFiles.uploadFailed"), t),
        );
      }
    },
    [cwd, load, t, teamWorkspace],
  );

  const remove = useCallback(
    async (entry: WorkspaceFileEntry) => {
      if (!teamWorkspace) return;
      try {
        await workspaceFilesApi.remove(
          teamWorkspace.workspace_id,
          entry.path,
          entry.version,
        );
        await load();
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaceFiles.deleteFailed"), t),
        );
        await load();
      }
    },
    [load, t, teamWorkspace],
  );

  const submitRename = useCallback(async () => {
    if (!teamWorkspace || !rename) return;
    try {
      await workspaceFilesApi.move(
        teamWorkspace.workspace_id,
        rename.entry.path,
        rename.destination,
        rename.entry.version,
      );
      setRename(null);
      await load();
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaceFiles.moveFailed"), t));
    }
  }, [load, rename, t, teamWorkspace]);

  const openHistory = useCallback(
    async (entry: WorkspaceFileEntry) => {
      if (!teamWorkspace) return;
      setHistory({ entry, rows: [], loading: true });
      try {
        const rows = await workspaceFilesApi.history(
          teamWorkspace.workspace_id,
          entry.path,
        );
        setHistory({ entry, rows, loading: false });
      } catch (err) {
        setHistory(null);
        message.error(
          apiErrorMessage(err, t("workspaceFiles.historyFailed"), t),
        );
      }
    },
    [t, teamWorkspace],
  );

  const downloadVersion = useCallback(
    async (entry: WorkspaceFileEntry, version: number) => {
      if (!teamWorkspace) return;
      try {
        const blob = await workspaceFilesApi.readVersion(
          teamWorkspace.workspace_id,
          entry.path,
          version,
        );
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${entry.name}.v${version}`;
        link.click();
        URL.revokeObjectURL(url);
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaceFiles.versionDownloadFailed"), t),
        );
      }
    },
    [t, teamWorkspace],
  );

  const restoreVersion = useCallback(
    async (entry: WorkspaceFileEntry, version: number) => {
      if (!teamWorkspace) return;
      try {
        await workspaceFilesApi.restore(
          teamWorkspace.workspace_id,
          entry.path,
          version,
          entry.version,
        );
        setHistory(null);
        await load();
        message.success(t("workspaceFiles.restored"));
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaceFiles.restoreFailed"), t),
        );
        await load();
      }
    },
    [load, t, teamWorkspace],
  );

  const refreshAcl = useCallback(async () => {
    if (!teamWorkspace) return;
    try {
      const rules = await workspaceFilesApi.listAcl(teamWorkspace.workspace_id);
      setAcl((current) =>
        current ? { ...current, rules, loading: false } : current,
      );
    } catch (err) {
      setAcl(null);
      message.error(apiErrorMessage(err, t("workspaceFiles.aclLoadFailed"), t));
    }
  }, [t, teamWorkspace]);

  const openAcl = useCallback(async () => {
    setAcl({
      rules: [],
      loading: true,
      path: cwd,
      readRole: "viewer",
      writeRole: "member",
    });
    await refreshAcl();
  }, [cwd, refreshAcl]);

  const saveAcl = useCallback(async () => {
    if (!teamWorkspace || !acl) return;
    try {
      await workspaceFilesApi.setAcl(teamWorkspace.workspace_id, {
        path: acl.path.trim() || ".",
        read_role: acl.readRole,
        write_role: acl.writeRole,
      });
      message.success(t("workspaceFiles.aclSaved"));
      await refreshAcl();
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaceFiles.aclSaveFailed"), t));
    }
  }, [acl, refreshAcl, t, teamWorkspace]);

  const deleteAcl = useCallback(
    async (path: string) => {
      if (!teamWorkspace) return;
      try {
        await workspaceFilesApi.deleteAcl(teamWorkspace.workspace_id, path);
        message.success(t("workspaceFiles.aclDeleted"));
        await refreshAcl();
      } catch (err) {
        message.error(
          apiErrorMessage(err, t("workspaceFiles.aclDeleteFailed"), t),
        );
      }
    },
    [refreshAcl, t, teamWorkspace],
  );

  const columns: ColumnsType<WorkspaceFileEntry> = [
    {
      title: t("workspaceFiles.name"),
      dataIndex: "name",
      render: (_value, entry) => (
        <button
          type="button"
          onClick={() => void openEntry(entry)}
          style={{
            border: "none",
            background: "transparent",
            padding: 0,
            cursor: "pointer",
            color: "var(--fn-text-primary)",
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          {entry.kind === "dir" ? (
            <Folder size={16} strokeWidth={1.8} />
          ) : (
            <FileText size={16} strokeWidth={1.8} />
          )}
          {entry.name}
        </button>
      ),
    },
    {
      title: t("workspaceFiles.size"),
      dataIndex: "size",
      width: 120,
      render: (size: number, entry) =>
        entry.kind === "file" ? formatBytes(size) : "—",
    },
    {
      title: "",
      width: 220,
      render: (_value, entry) =>
        entry.kind === "file" ? (
          <div style={{ display: "flex", gap: 4 }}>
            <Button
              size="small"
              type="text"
              icon={<Download size={14} />}
              aria-label={t("workspaceFiles.download")}
              onClick={() => void download(entry)}
            />
            {isManager ? (
              <Button
                size="small"
                type="text"
                icon={<History size={14} />}
                aria-label={t("workspaceFiles.history")}
                onClick={() => void openHistory(entry)}
              />
            ) : null}
            {!readOnly ? (
              <>
                {isEditable(entry.name) ? (
                  <Button
                    size="small"
                    type="text"
                    icon={<Pencil size={14} />}
                    aria-label={t("workspaceFiles.edit")}
                    onClick={() => void openEntry(entry)}
                  />
                ) : null}
                <Button
                  size="small"
                  type="text"
                  icon={<ChevronRight size={14} />}
                  aria-label={t("workspaceFiles.rename")}
                  onClick={() =>
                    setRename({
                      entry,
                      destination: joinPath(parentOf(entry.path), entry.name),
                    })
                  }
                />
                <Popconfirm
                  title={t("workspaceFiles.deleteConfirm")}
                  onConfirm={() => void remove(entry)}
                >
                  <Button
                    size="small"
                    danger
                    type="text"
                    icon={<Trash2 size={14} />}
                    aria-label={t("workspaceFiles.delete")}
                  />
                </Popconfirm>
              </>
            ) : null}
          </div>
        ) : null,
    },
  ];

  const roleOptions: { value: WorkspacePathAclRole; label: string }[] = [
    { value: "viewer", label: t("workspaces.roles.viewer") },
    { value: "member", label: t("workspaces.roles.member") },
    { value: "admin", label: t("workspaces.roles.admin") },
  ];

  const versionColumns: ColumnsType<WorkspaceFileVersion> = [
    {
      title: t("workspaceFiles.versionColumn"),
      dataIndex: "version",
      width: 90,
      render: (version: number) => `v${version}`,
    },
    {
      title: t("workspaceFiles.size"),
      dataIndex: "size",
      width: 110,
      render: (size: number) => formatBytes(size),
    },
    {
      title: t("workspaceFiles.time"),
      dataIndex: "created_at",
      render: (createdAt: number) => formatServerDateTime(createdAt, timeZone),
    },
    {
      title: "",
      width: 200,
      render: (_value, row) =>
        history ? (
          <Space size={4}>
            <Button
              size="small"
              icon={<Download size={14} />}
              onClick={() => void downloadVersion(history.entry, row.version)}
            >
              {t("workspaceFiles.download")}
            </Button>
            <Popconfirm
              title={t("workspaceFiles.restoreConfirm", {
                version: row.version,
              })}
              onConfirm={() => void restoreVersion(history.entry, row.version)}
            >
              <Button size="small" type="primary">
                {t("workspaceFiles.restore")}
              </Button>
            </Popconfirm>
          </Space>
        ) : null,
    },
  ];

  const aclColumns: ColumnsType<WorkspacePathAclRule> = [
    {
      title: t("workspaceFiles.aclPath"),
      dataIndex: "path",
      render: (path: string) => <span className="mono">{path}</span>,
    },
    {
      title: t("workspaceFiles.aclReadRole"),
      dataIndex: "read_role",
      width: 130,
      render: (role: WorkspacePathAclRole) =>
        roleOptions.find((option) => option.value === role)?.label ?? role,
    },
    {
      title: t("workspaceFiles.aclWriteRole"),
      dataIndex: "write_role",
      width: 130,
      render: (role: WorkspacePathAclRole) =>
        roleOptions.find((option) => option.value === role)?.label ?? role,
    },
    {
      title: "",
      width: 70,
      render: (_value, row) => (
        <Popconfirm
          title={t("workspaceFiles.aclDeleteConfirm")}
          onConfirm={() => void deleteAcl(row.path)}
        >
          <Button
            size="small"
            danger
            type="text"
            icon={<Trash2 size={14} />}
            aria-label={t("workspaceFiles.delete")}
          />
        </Popconfirm>
      ),
    },
  ];

  const crumbs = cwd === "." ? [] : cwd.split("/");

  return (
    <PageShell
      title={t("workspaceFiles.title")}
      subtitle={t("workspaceFiles.subtitle")}
    >
      {!teamWorkspace ? (
        <div style={{ padding: 24 }}>{t("workspaceFiles.personalNotice")}</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Button
              size="small"
              onClick={() => setCwd(".")}
              disabled={cwd === "."}
            >
              {t("workspaceFiles.root")}
            </Button>
            {crumbs.map((crumb, index) => (
              <span key={crumb + index} style={{ display: "flex", gap: 4 }}>
                <ChevronRight size={14} />
                <button
                  type="button"
                  onClick={() => setCwd(crumbs.slice(0, index + 1).join("/"))}
                  style={{
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    color: "var(--fn-text-primary)",
                  }}
                >
                  {crumb}
                </button>
              </span>
            ))}
            <div style={{ flex: 1 }} />
            {isManager ? (
              <Button
                size="small"
                icon={<Shield size={14} />}
                onClick={() => void openAcl()}
              >
                {t("workspaceFiles.acl")}
              </Button>
            ) : null}
            <Button
              size="small"
              icon={<RefreshCw size={14} />}
              onClick={() => void load()}
            >
              {t("workspaceFiles.refresh")}
            </Button>
            {!readOnly ? (
              <>
                <Button
                  size="small"
                  icon={<Upload size={14} />}
                  onClick={() => uploadRef.current?.click()}
                >
                  {t("workspaceFiles.upload")}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<Plus size={14} />}
                  onClick={() => void createFile()}
                >
                  {t("workspaceFiles.newFile")}
                </Button>
              </>
            ) : null}
            <input
              ref={uploadRef}
              type="file"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }}
            />
          </div>
          <Table
            rowKey="path"
            size="small"
            loading={loading}
            columns={columns}
            dataSource={entries}
            pagination={false}
          />
        </div>
      )}

      <Modal
        open={edit !== null}
        title={
          edit?.entry ? t("workspaceFiles.edit") : t("workspaceFiles.newFile")
        }
        onCancel={() => setEdit(null)}
        onOk={() => (edit?.entry ? void saveEdit() : void saveNewFile())}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        width={720}
      >
        <Spin spinning={false}>
          <Input.TextArea
            value={edit?.content ?? ""}
            onChange={(event) =>
              setEdit((current) =>
                current ? { ...current, content: event.target.value } : current,
              )
            }
            autoSize={{ minRows: 12, maxRows: 24 }}
          />
        </Spin>
      </Modal>

      <Modal
        open={rename !== null}
        title={t("workspaceFiles.rename")}
        onCancel={() => setRename(null)}
        onOk={() => void submitRename()}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
      >
        <Input
          value={rename?.destination ?? ""}
          onChange={(event) =>
            setRename((current) =>
              current
                ? { ...current, destination: event.target.value }
                : current,
            )
          }
        />
      </Modal>

      <Modal
        open={history !== null}
        title={t("workspaceFiles.historyTitle", {
          name: history?.entry.name ?? "",
        })}
        footer={null}
        width={680}
        onCancel={() => setHistory(null)}
      >
        <Table
          rowKey={(row) => `${row.version}:${row.sha256}`}
          size="small"
          loading={history?.loading}
          columns={versionColumns}
          dataSource={history?.rows ?? []}
          pagination={false}
          locale={{ emptyText: t("workspaceFiles.historyEmpty") }}
        />
      </Modal>

      <Modal
        open={acl !== null}
        title={t("workspaceFiles.aclTitle")}
        footer={null}
        width={760}
        onCancel={() => setAcl(null)}
      >
        <p style={{ marginTop: 0 }}>{t("workspaceFiles.aclHint")}</p>
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <Input
            value={acl?.path ?? ""}
            placeholder={t("workspaceFiles.aclPath")}
            onChange={(event) =>
              setAcl((current) =>
                current ? { ...current, path: event.target.value } : current,
              )
            }
            style={{ flex: 1 }}
          />
          <Select
            value={acl?.readRole}
            options={roleOptions}
            onChange={(readRole) =>
              setAcl((current) =>
                current ? { ...current, readRole } : current,
              )
            }
            style={{ width: 140 }}
            aria-label={t("workspaceFiles.aclReadRole")}
          />
          <Select
            value={acl?.writeRole}
            options={roleOptions}
            onChange={(writeRole) =>
              setAcl((current) =>
                current ? { ...current, writeRole } : current,
              )
            }
            style={{ width: 140 }}
            aria-label={t("workspaceFiles.aclWriteRole")}
          />
          <Button type="primary" onClick={() => void saveAcl()}>
            {t("workspaceFiles.aclAdd")}
          </Button>
        </div>
        <Table
          rowKey="path"
          size="small"
          loading={acl?.loading}
          columns={aclColumns}
          dataSource={acl?.rules ?? []}
          pagination={false}
          locale={{ emptyText: t("workspaceFiles.aclEmpty") }}
        />
      </Modal>
    </PageShell>
  );
}
