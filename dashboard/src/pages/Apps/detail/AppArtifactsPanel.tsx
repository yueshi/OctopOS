import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
} from "antd";
import {
  Download,
  RefreshCw,
  Trash2,
  Upload as UploadIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  appsApi,
  type AppArtifact,
  type AppArtifactUploadOptions,
} from "../../../api/modules/apps";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { message } from "../../../utils/antdMessage";
import { apiErrorMessage } from "../../../utils/apiError";
import { formatBytes } from "../../../utils/formatBytes";
import { formatServerDateTime } from "../../../utils/formatMessageTime";
import { saveBlobAsFile } from "../../../utils/saveBlobAsFile";

const KIND_OPTIONS = [
  "model",
  "texture",
  "image",
  "audio",
  "video",
  "report",
  "file",
];

interface Props {
  appId: string;
  canManage: boolean;
  canPublish: boolean;
  /** When present, list/upload only artifacts attached to this table/row. */
  tableKey?: string;
  rowId?: string;
}

export default function AppArtifactsPanel({
  appId,
  canManage,
  canPublish,
  tableKey,
  rowId,
}: Props) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const [artifacts, setArtifacts] = useState<AppArtifact[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [kind, setKind] = useState("file");
  const [visibility, setVisibility] =
    useState<AppArtifactUploadOptions["visibility"]>("private");
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const payload = await appsApi.artifacts(appId, {
        limit: 500,
        tableKey,
        rowId,
      });
      setArtifacts(payload.artifacts);
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          t("apps.artifactsLoadFailed", "Could not load artifacts"),
          t,
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [appId, rowId, t, tableKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (file: File) => {
    setUploading(true);
    try {
      await appsApi.uploadArtifact(appId, file, {
        kind,
        visibility,
        tableKey,
        rowId,
      });
      message.success(t("apps.artifactsUploaded", "Artifact uploaded"));
      await load();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("apps.artifactsUploadFailed", "Could not upload artifact"),
          t,
        ),
      );
    } finally {
      setUploading(false);
    }
  };

  const download = async (artifact: AppArtifact) => {
    try {
      const blob = await appsApi.artifactDownload(appId, artifact.artifact_id);
      await saveBlobAsFile(blob, artifact.name);
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("apps.artifactsDownloadFailed", "Could not download artifact"),
          t,
        ),
      );
    }
  };

  const remove = async (artifact: AppArtifact) => {
    try {
      await appsApi.deleteArtifact(appId, artifact.artifact_id);
      message.success(t("apps.artifactsDeleted", "Artifact deleted"));
      await load();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("apps.artifactsDeleteFailed", "Could not delete artifact"),
          t,
        ),
      );
    }
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Space wrap>
        <Select
          value={kind}
          onChange={setKind}
          options={KIND_OPTIONS.map((value) => ({
            value,
            label: t(`apps.artifactsKind_${value}`, value),
          }))}
          style={{ width: 150 }}
          aria-label={t("apps.artifactsKind", "Kind")}
        />
        <Select
          value={visibility}
          onChange={setVisibility}
          options={[
            {
              value: "private",
              label: t("apps.artifactsVisibility_private", "Private"),
            },
            { value: "app", label: t("apps.artifactsVisibility_app", "App") },
            ...(canPublish
              ? [
                  {
                    value: "public_link",
                    label: t(
                      "apps.artifactsVisibility_public_link",
                      "Public link",
                    ),
                  },
                ]
              : []),
          ]}
          style={{ width: 160 }}
          aria-label={t("apps.artifactsVisibility", "Visibility")}
        />
        {canManage ? (
          <Upload
            showUploadList={false}
            beforeUpload={(file) => {
              void upload(file);
              return false;
            }}
          >
            <Button icon={<UploadIcon size={15} />} loading={uploading}>
              {t("apps.artifactsUpload", "Upload artifact")}
            </Button>
          </Upload>
        ) : null}
        <Button
          icon={<RefreshCw size={15} />}
          onClick={() => void load()}
          loading={loading}
        >
          {t("apps.refresh", "Refresh")}
        </Button>
      </Space>
      <Table<AppArtifact>
        rowKey="artifact_id"
        size="small"
        loading={loading}
        dataSource={artifacts}
        pagination={false}
        locale={{
          emptyText: t("apps.artifactsEmpty", "No artifacts yet."),
        }}
        columns={[
          {
            title: t("apps.artifactsName", "Name"),
            dataIndex: "name",
            ellipsis: true,
          },
          {
            title: t("apps.artifactsKind", "Kind"),
            dataIndex: "kind",
            width: 100,
            render: (value: string) => <Tag>{value}</Tag>,
          },
          {
            title: t("apps.artifactsSize", "Size"),
            dataIndex: "bytes",
            width: 90,
            render: (value: number) => formatBytes(value),
          },
          {
            title: t("apps.artifactsVisibility", "Visibility"),
            dataIndex: "visibility",
            width: 110,
            render: (value: string) => <Tag>{value}</Tag>,
          },
          {
            title: t("apps.artifactsAttached", "Attached"),
            key: "attached",
            width: 180,
            render: (_value, artifact) => {
              if (!artifact.table_key) return "—";
              return artifact.row_id
                ? `${artifact.table_key} / ${artifact.row_id}`
                : artifact.table_key;
            },
          },
          {
            title: t("apps.artifactsCreated", "Created"),
            dataIndex: "created_at",
            width: 170,
            render: (value: number) => formatServerDateTime(value, timezone),
          },
          {
            title: t("apps.artifactsActions", "Actions"),
            key: "actions",
            width: 120,
            render: (_value, artifact) => (
              <Space size="small">
                <Button
                  type="text"
                  size="small"
                  icon={<Download size={14} />}
                  aria-label={t("apps.artifactsDownload", "Download")}
                  onClick={() => void download(artifact)}
                />
                {canManage ? (
                  <Popconfirm
                    title={t(
                      "apps.artifactsDeleteConfirm",
                      "Delete this artifact?",
                    )}
                    onConfirm={() => void remove(artifact)}
                  >
                    <Button
                      type="text"
                      danger
                      size="small"
                      icon={<Trash2 size={14} />}
                      aria-label={t("apps.artifactsDelete", "Delete")}
                    />
                  </Popconfirm>
                ) : null}
              </Space>
            ),
          },
        ]}
      />
      <Typography.Text type="secondary">
        {t(
          "apps.artifactsHint",
          "Artifacts are stored in the app workspace. Attach them to a table or row from the chat agent.",
        )}
      </Typography.Text>
    </Space>
  );
}
