import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  Archive,
  Building2,
  Plus,
  RotateCcw,
  Trash2,
  UserPlus,
} from "lucide-react";
import { Button, Input, InputNumber, Modal, Select, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import PageShell from "../../layouts/PageShell";
import { message } from "@/utils/antdMessage";
import { useWorkspace } from "../../context/WorkspaceContext";
import {
  workspacesApi,
  type InviteRole,
  type RemovalPreview,
  type WorkspaceMember,
  type WorkspaceRole,
} from "../../api/modules/workspaces";
import {
  workspaceInvitesApi,
  type CreatedWorkspaceInvite,
  type WorkspaceInvite,
} from "../../api/modules/workspaceInvites";
import { apiErrorMessage } from "../../utils/apiError";

const ROLES: WorkspaceRole[] = ["owner", "admin", "member", "viewer"];
const INVITE_ROLES: InviteRole[] = ["admin", "member", "viewer"];

export default function WorkspacesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { currentWorkspace, refresh, selectWorkspace } = useWorkspace();
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [invites, setInvites] = useState<WorkspaceInvite[]>([]);
  const [inviteUses, setInviteUses] = useState(1);
  const [createdInvite, setCreatedInvite] =
    useState<CreatedWorkspaceInvite | null>(null);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState("");
  const [username, setUsername] = useState("");
  const [inviteRole, setInviteRole] = useState<InviteRole>("member");
  const [removal, setRemoval] = useState<{
    member: WorkspaceMember;
    preview: RemovalPreview;
    transferTo: number | null;
  } | null>(null);

  const workspaceId = currentWorkspace?.workspace_id ?? null;
  const isTeam = currentWorkspace?.kind === "team";
  const isArchived = currentWorkspace?.status === "archived";

  const loadMembers = useCallback(async () => {
    if (!workspaceId || !isTeam) {
      setMembers([]);
      return;
    }
    setLoading(true);
    try {
      const [memberRows, inviteRows] = await Promise.all([
        workspacesApi.listMembers(workspaceId),
        workspaceInvitesApi.list(workspaceId),
      ]);
      setMembers(memberRows);
      setInvites(inviteRows);
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.loadFailed"), t));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, isTeam, t]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const createWorkspace = useCallback(async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const created = await workspacesApi.create(name);
      setNewName("");
      await refresh();
      selectWorkspace(created.workspace_id);
      message.success(t("workspaces.create"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.createFailed"), t));
    }
  }, [newName, refresh, selectWorkspace, t]);

  const addMember = useCallback(async () => {
    if (!workspaceId || !username.trim()) return;
    try {
      await workspacesApi.addMember(workspaceId, username.trim(), inviteRole);
      setUsername("");
      await loadMembers();
      message.success(t("workspaces.addMember"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.addFailed"), t));
    }
  }, [workspaceId, username, inviteRole, loadMembers, t]);

  const changeRole = useCallback(
    async (member: WorkspaceMember, role: WorkspaceRole) => {
      if (!workspaceId) return;
      try {
        await workspacesApi.updateMemberRole(workspaceId, member.user_id, role);
        await loadMembers();
      } catch (err) {
        message.error(apiErrorMessage(err, t("workspaces.roleFailed"), t));
      }
    },
    [workspaceId, loadMembers, t],
  );

  const createInvite = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const created = await workspaceInvitesApi.create(workspaceId, {
        role: inviteRole,
        max_uses: inviteUses,
      });
      setCreatedInvite(created);
      await loadMembers();
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.inviteFailed"), t));
    }
  }, [workspaceId, inviteRole, inviteUses, loadMembers, t]);

  const revokeInvite = useCallback(
    async (invite: WorkspaceInvite) => {
      if (!workspaceId) return;
      try {
        await workspaceInvitesApi.revoke(workspaceId, invite.invite_id);
        await loadMembers();
      } catch (err) {
        message.error(apiErrorMessage(err, t("workspaces.inviteFailed"), t));
      }
    },
    [workspaceId, loadMembers, t],
  );

  const openRemoval = useCallback(
    async (member: WorkspaceMember) => {
      if (!workspaceId) return;
      try {
        const preview = await workspacesApi.removalPreview(
          workspaceId,
          member.user_id,
        );
        setRemoval({
          member,
          preview,
          transferTo: preview.requires_transfer
            ? members.find(
                (item) =>
                  item.user_id !== member.user_id &&
                  item.status === "active" &&
                  item.role !== "viewer",
              )?.user_id ?? null
            : null,
        });
      } catch (err) {
        message.error(apiErrorMessage(err, t("workspaces.removeFailed"), t));
      }
    },
    [workspaceId, members, t],
  );

  const confirmRemoval = useCallback(async () => {
    if (!workspaceId || !removal) return;
    try {
      await workspacesApi.removeMember(
        workspaceId,
        removal.member.user_id,
        removal.transferTo,
      );
      setRemoval(null);
      await loadMembers();
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.removeFailed"), t));
    }
  }, [workspaceId, removal, loadMembers, t]);

  const toggleArchive = useCallback(async () => {
    if (!workspaceId) return;
    try {
      if (isArchived) await workspacesApi.restore(workspaceId);
      else await workspacesApi.archive(workspaceId);
      await refresh();
    } catch (err) {
      message.error(apiErrorMessage(err, t("workspaces.loadFailed"), t));
    }
  }, [workspaceId, isArchived, refresh, t]);

  const inviteColumns: ColumnsType<WorkspaceInvite> = useMemo(
    () => [
      {
        title: t("workspaces.role"),
        dataIndex: "role",
        width: 120,
        render: (role: WorkspaceRole) => t(`workspaces.roles.${role}`),
      },
      {
        title: t("workspaces.inviteUses"),
        width: 120,
        render: (_value, invite) => `${invite.used_count}/${invite.max_uses}`,
      },
      {
        title: t("workspaces.status"),
        width: 120,
        render: (_value, invite) => <Tag>{invite.status}</Tag>,
      },
      {
        title: "",
        width: 90,
        render: (_value, invite) =>
          invite.status === "active" ? (
            <Button
              size="small"
              danger
              type="text"
              onClick={() => void revokeInvite(invite)}
            >
              {t("workspaces.revoke")}
            </Button>
          ) : null,
      },
    ],
    [revokeInvite, t],
  );

  const columns: ColumnsType<WorkspaceMember> = useMemo(
    () => [
      {
        title: t("workspaces.username"),
        dataIndex: "username",
        render: (_value, member) => (
          <span>
            {member.display_name || member.username}
            {member.status === "removed" ? (
              <Tag style={{ marginInlineStart: 8 }}>
                {t("workspaces.removed")}
              </Tag>
            ) : null}
          </span>
        ),
      },
      {
        title: t("workspaces.role"),
        dataIndex: "role",
        width: 160,
        render: (role: WorkspaceRole, member) => (
          <Select
            size="small"
            value={role}
            disabled={member.status === "removed"}
            options={ROLES.map((item) => ({
              value: item,
              label: t(`workspaces.roles.${item}`),
            }))}
            onChange={(next) => void changeRole(member, next)}
          />
        ),
      },
      {
        title: "",
        width: 90,
        render: (_value, member) =>
          member.status === "active" ? (
            <Button
              size="small"
              danger
              type="text"
              icon={<Trash2 size={14} />}
              aria-label={t("workspaces.remove")}
              onClick={() => void openRemoval(member)}
            />
          ) : null,
      },
    ],
    [changeRole, openRemoval, t],
  );

  const recipients = useMemo(
    () =>
      members.filter(
        (member) =>
          member.status === "active" &&
          member.role !== "viewer" &&
          member.user_id !== removal?.member.user_id,
      ),
    [members, removal],
  );

  return (
    <PageShell
      title={t("workspaces.title")}
      subtitle={t("workspaces.subtitle")}
    >
      {!currentWorkspace ? (
        <div style={{ padding: 24 }}>{t("workspaces.empty")}</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <Building2 size={18} />
            <strong style={{ fontSize: 16 }}>
              {currentWorkspace.kind === "personal"
                ? t("workspaces.personalSpace")
                : currentWorkspace.name || currentWorkspace.workspace_id}
            </strong>
            {isArchived ? <Tag>{t("workspaces.archived")}</Tag> : null}
            {isTeam ? (
              <Button
                size="small"
                icon={
                  isArchived ? <RotateCcw size={14} /> : <Archive size={14} />
                }
                onClick={() => void toggleArchive()}
              >
                {isArchived ? t("workspaces.restore") : t("workspaces.archive")}
              </Button>
            ) : null}
            {isTeam ? (
              <>
                <Button
                  size="small"
                  onClick={() => navigate("/workspace-threads")}
                >
                  {t("workspaces.sharedThreadsTitle")}
                </Button>
                <Button
                  size="small"
                  onClick={() => navigate("/workspace-boards")}
                >
                  {t("workspaces.boardsTitle")}
                </Button>
                <Button
                  size="small"
                  onClick={() => navigate("/workspace-memory")}
                >
                  {t("workspaces.memoryTitle")}
                </Button>
                <Button size="small" onClick={() => navigate("/data-center")}>
                  {t("dataCenter.title")}
                </Button>
              </>
            ) : null}
          </div>

          {!isTeam ? (
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                flexWrap: "wrap",
              }}
            >
              <span>{t("workspaces.personalNotice")}</span>
              <Input
                value={newName}
                placeholder={t("workspaces.workspaceName")}
                onChange={(event) => setNewName(event.target.value)}
                style={{ maxWidth: 260 }}
              />
              <Button
                type="primary"
                icon={<Plus size={14} />}
                onClick={() => void createWorkspace()}
              >
                {t("workspaces.create")}
              </Button>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Input
                  value={username}
                  placeholder={t("workspaces.username")}
                  onChange={(event) => setUsername(event.target.value)}
                  style={{ maxWidth: 220 }}
                />
                <Select
                  value={inviteRole}
                  options={INVITE_ROLES.map((item) => ({
                    value: item,
                    label: t(`workspaces.roles.${item}`),
                  }))}
                  onChange={setInviteRole}
                  style={{ width: 140 }}
                />
                <Button
                  type="primary"
                  icon={<UserPlus size={14} />}
                  disabled={isArchived || !username.trim()}
                  onClick={() => void addMember()}
                >
                  {t("workspaces.addMember")}
                </Button>
              </div>
              <Table
                rowKey="user_id"
                size="small"
                loading={loading}
                columns={columns}
                dataSource={members}
                pagination={false}
              />
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  flexWrap: "wrap",
                  marginTop: 8,
                }}
              >
                <strong>{t("workspaces.invites")}</strong>
                <Select
                  value={inviteRole}
                  options={INVITE_ROLES.map((item) => ({
                    value: item,
                    label: t(`workspaces.roles.${item}`),
                  }))}
                  onChange={setInviteRole}
                  style={{ width: 140 }}
                />
                <InputNumber
                  min={1}
                  max={1000}
                  value={inviteUses}
                  onChange={(value) => setInviteUses(value ?? 1)}
                  style={{ width: 110 }}
                />
                <Button
                  type="primary"
                  disabled={isArchived}
                  onClick={() => void createInvite()}
                >
                  {t("workspaces.createInvite")}
                </Button>
              </div>
              <Table
                rowKey="invite_id"
                size="small"
                columns={inviteColumns}
                dataSource={invites}
                pagination={false}
              />
            </>
          )}
        </div>
      )}

      <Modal
        open={createdInvite !== null}
        title={t("workspaces.inviteCreated")}
        onCancel={() => setCreatedInvite(null)}
        onOk={() => setCreatedInvite(null)}
        okText={t("common.close")}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div>{t("workspaces.inviteTokenHint")}</div>
          <Input
            readOnly
            value={createdInvite?.token ?? ""}
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button
            onClick={() => {
              if (createdInvite) {
                void navigator.clipboard.writeText(createdInvite.token);
                message.success(t("workspaces.inviteCopied"));
              }
            }}
          >
            {t("workspaces.copyToken")}
          </Button>
        </div>
      </Modal>

      <Modal
        open={removal !== null}
        title={t("workspaces.removeTitle")}
        okText={t("workspaces.remove")}
        okButtonProps={{ danger: true }}
        onOk={() => void confirmRemoval()}
        onCancel={() => setRemoval(null)}
      >
        {removal ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              {t("workspaces.username")}: {removal.member.username}
            </div>
            <div>{t("workspaces.removeHint")}</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              {Object.entries(removal.preview.counts)
                .filter(([, count]) => count > 0)
                .map(([key, count]) => (
                  <Tag key={key}>
                    {t(`workspaces.counts.${key}`)}: {count}
                  </Tag>
                ))}
            </div>
            {removal.preview.requires_transfer ? (
              <Select
                value={removal.transferTo ?? undefined}
                placeholder={t("workspaces.transferTo")}
                options={recipients.map((member) => ({
                  value: member.user_id,
                  label: member.display_name || member.username,
                }))}
                onChange={(value) =>
                  setRemoval((current) =>
                    current ? { ...current, transferTo: value } : current,
                  )
                }
              />
            ) : null}
          </div>
        ) : null}
      </Modal>
    </PageShell>
  );
}
