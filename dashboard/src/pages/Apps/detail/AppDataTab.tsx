import {
  Alert,
  Button,
  Input,
  Popconfirm,
  Popover,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  Download,
  History as HistoryIcon,
  Link2,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
  Upload as UploadIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  AppColumn,
  AppDetail,
  AppRowMeta,
  AppSource,
} from "../../../api/modules/apps";

const { Text } = Typography;

export const SOURCE_COLUMN_WIDTH = 90;
export const ACTIONS_COLUMN_WIDTH = 280;

/** Fixed width for a data column, by its schema type. */
export function dataColumnWidth(type: string): number {
  switch (type) {
    case "integer":
    case "number":
      return 110;
    case "boolean":
      return 100;
    case "date":
      return 130;
    case "datetime":
      return 170;
    case "enum":
      return 140;
    case "text":
      return 260;
    case "reference":
      return 200;
    default:
      return 180;
  }
}

export interface DataRowView {
  row: Record<string, string>;
  meta?: AppRowMeta;
}

interface Props {
  tables: AppDetail["tables"];
  dataTable: string;
  onTableChange: (table: string) => void;
  canEditRows: boolean;
  columns: AppColumn[];
  rows: DataRowView[];
  refs?: Record<string, Record<string, string>>;
  loading: boolean;
  page: number;
  pageSize: number;
  total: number;
  tableWidth: number;
  search: string;
  onSearchChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onAddRow: () => void;
  onExport?: () => void;
  onBackup?: () => void;
  onEditRow: (
    meta: AppRowMeta | undefined,
    row: Record<string, string>,
  ) => void;
  onDeleteRow: (meta: AppRowMeta | undefined) => void;
  onViewHistory?: (meta: AppRowMeta | undefined) => void;
  onRunTask?: (meta: AppRowMeta | undefined) => void;
  table?: AppDetail["tables"][number];
  source?: AppSource;
  onSetTableVisibility?: (tableKey: string, checked: boolean) => void;
  onSetTableMemberVisible?: (tableKey: string, checked: boolean) => void;
  onOpenImport?: (tableKey: string) => void;
  onOpenSourceModal?: (tableKey: string) => void;
  onRunSource?: (source: AppSource) => void;
  onRemoveSource?: (source: AppSource) => void;
}

export default function AppDataTab({
  tables,
  dataTable,
  onTableChange,
  canEditRows,
  columns,
  rows,
  refs = {},
  loading,
  page,
  pageSize,
  total,
  tableWidth,
  search,
  onSearchChange,
  onPageChange,
  onAddRow,
  onExport,
  onBackup,
  onEditRow,
  onDeleteRow,
  onViewHistory,
  onRunTask,
  table,
  source,
  onSetTableVisibility,
  onSetTableMemberVisible,
  onOpenImport,
  onOpenSourceModal,
  onRunSource,
  onRemoveSource,
}: Props) {
  const { t } = useTranslation();
  const hasTableSettings = Boolean(
    table &&
      (onSetTableVisibility ||
        onSetTableMemberVisible ||
        onOpenImport ||
        onOpenSourceModal ||
        source),
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        minHeight: 0,
      }}
    >
      <Space wrap>
        {tables.length > 1 && (
          <Space size={4}>
            <Text type="secondary">{t("apps.tableLabel")}</Text>
            <Select
              size="small"
              value={dataTable}
              onChange={onTableChange}
              options={tables.map((item) => ({
                value: item.table_key,
                label: item.label || item.table_key,
              }))}
            />
          </Space>
        )}
        {hasTableSettings && table ? (
          <Popover
            trigger="click"
            placement="bottomLeft"
            content={
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                {onSetTableVisibility ? (
                  <Tooltip
                    title={
                      table.row_scope === "user"
                        ? t(
                            "apps.userTableNotPublicHint",
                            "Per-user tables are never shown on the public link.",
                          )
                        : undefined
                    }
                  >
                    <Space size={8}>
                      <Text style={{ fontSize: 13 }}>
                        {t("apps.publicTable")}
                      </Text>
                      <Switch
                        size="small"
                        checked={
                          Boolean(table.public_visible) &&
                          table.row_scope !== "user"
                        }
                        disabled={table.row_scope === "user"}
                        onChange={(checked) =>
                          onSetTableVisibility(table.table_key, checked)
                        }
                      />
                    </Space>
                  </Tooltip>
                ) : null}
                {onSetTableMemberVisible ? (
                  <Space size={8}>
                    <Text style={{ fontSize: 13 }}>
                      {t("apps.memberVisibleTables")}
                    </Text>
                    <Switch
                      size="small"
                      checked={table.member_visible === true}
                      onChange={(checked) =>
                        onSetTableMemberVisible(table.table_key, checked)
                      }
                    />
                  </Space>
                ) : null}
                {onOpenImport || onOpenSourceModal || source ? (
                  <Space wrap size={8}>
                    {onOpenImport ? (
                      <Button
                        size="small"
                        type="text"
                        icon={<UploadIcon size={13} />}
                        onClick={() => onOpenImport(table.table_key)}
                      >
                        {t("apps.importButton")}
                      </Button>
                    ) : null}
                    {onOpenSourceModal ? (
                      <Button
                        size="small"
                        type="text"
                        icon={<Link2 size={13} />}
                        onClick={() => onOpenSourceModal(table.table_key)}
                      >
                        {t("apps.sourceButton")}
                      </Button>
                    ) : null}
                  </Space>
                ) : null}
                {source ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      paddingTop: 8,
                      borderTop: "1px dashed rgba(5, 5, 5, 0.08)",
                    }}
                  >
                    <Tag
                      color={
                        source.last_status === "error"
                          ? "red"
                          : source.last_status === "ok"
                          ? "green"
                          : "default"
                      }
                      style={{ marginInlineEnd: 0 }}
                    >
                      {source.last_status === "error"
                        ? t("apps.sourceStatusError")
                        : source.last_status === "ok"
                        ? t("apps.sourceStatusOk")
                        : t("apps.sourceStatusPending")}
                    </Tag>
                    <Text
                      type="secondary"
                      style={{ fontSize: 12, flex: "1 1 120px", minWidth: 0 }}
                      ellipsis
                    >
                      {source.kind === "workspace_file"
                        ? String(source.params.path || "")
                        : String(source.params.tool || "")}
                    </Text>
                    {onRunSource ? (
                      <Button
                        size="small"
                        type="text"
                        icon={<RefreshCw size={13} />}
                        onClick={() => onRunSource(source)}
                      >
                        {t("apps.sourceRun")}
                      </Button>
                    ) : null}
                    {onRemoveSource ? (
                      <Popconfirm
                        title={t("apps.sourceDeleteTitle")}
                        description={t("apps.sourceDeleteConfirm")}
                        okButtonProps={{ danger: true }}
                        okText={t("apps.delete")}
                        cancelText={t("common.cancel")}
                        onConfirm={() => onRemoveSource(source)}
                      >
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<Trash2 size={13} />}
                        />
                      </Popconfirm>
                    ) : null}
                  </div>
                ) : null}
              </div>
            }
          >
            <Button size="small" icon={<Settings2 size={14} />}>
              {t("apps.tableSettings", "Table settings")}
            </Button>
          </Popover>
        ) : null}
        {canEditRows && (
          <Button
            type="primary"
            size="small"
            icon={<Plus size={14} />}
            onClick={onAddRow}
          >
            {t("apps.addRow")}
          </Button>
        )}
        {onExport && (
          <Button
            size="small"
            icon={<UploadIcon size={14} />}
            onClick={onExport}
          >
            {t("apps.exportCsv")}
          </Button>
        )}
        {onBackup && (
          <Button size="small" icon={<Download size={14} />} onClick={onBackup}>
            {t("apps.backup")}
          </Button>
        )}
        <Input.Search
          size="small"
          allowClear
          value={search}
          placeholder={t("apps.searchRows")}
          onChange={(event) => onSearchChange(event.target.value)}
          style={{ width: 200 }}
        />
      </Space>
      {columns.some((column) => column.pii) && (
        <Alert
          type="warning"
          showIcon
          message={t("apps.piiNotice")}
          style={{ marginBottom: 8 }}
        />
      )}
      <Table
        size="small"
        rowKey={(_, index) => `${page}-${index ?? 0}`}
        loading={loading}
        dataSource={rows.map((item) => item.row)}
        locale={{ emptyText: t("apps.emptyRows") }}
        scroll={{ x: tableWidth }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: false,
          onChange: onPageChange,
        }}
        columns={[
          ...columns.map((column) => ({
            title: (
              <Space size={4}>
                {column.label || column.name}
                {column.pii ? <Tag color="red">{t("apps.piiTag")}</Tag> : null}
              </Space>
            ),
            dataIndex: column.name,
            key: column.name,
            width: dataColumnWidth(column.type),
            ellipsis: true,
            render:
              column.type === "reference"
                ? (value: unknown) => {
                    const rowId = String(value ?? "");
                    return refs[column.name]?.[rowId] || rowId;
                  }
                : undefined,
          })),
          {
            title: t("apps.source"),
            key: "__source",
            width: SOURCE_COLUMN_WIDTH,
            render: (_: unknown, __: unknown, index: number) =>
              rows[index]?.meta?.source || "manual",
          },
          {
            title: t("apps.actions"),
            key: "__actions",
            width: ACTIONS_COLUMN_WIDTH,
            render: (_: unknown, __: unknown, index: number) => (
              <Space size={4}>
                {onRunTask ? (
                  <Button
                    size="small"
                    type="link"
                    icon={<Sparkles size={14} />}
                    disabled={!rows[index]?.meta?.row_id}
                    onClick={() => onRunTask(rows[index]?.meta)}
                  >
                    {t("apps.runTaskAction")}
                  </Button>
                ) : null}
                {onViewHistory && (
                  <Button
                    size="small"
                    type="link"
                    icon={<HistoryIcon size={14} />}
                    disabled={!rows[index]?.meta?.row_id}
                    onClick={() => onViewHistory(rows[index]?.meta)}
                  >
                    {t("apps.history")}
                  </Button>
                )}
                {canEditRows && (
                  <>
                    <Button
                      size="small"
                      type="link"
                      disabled={!rows[index]?.meta?.row_id}
                      onClick={() =>
                        onEditRow(rows[index]?.meta, rows[index]?.row ?? {})
                      }
                    >
                      {t("apps.editRow")}
                    </Button>
                    <Popconfirm
                      title={t("apps.rowDeleteConfirm")}
                      okText={t("apps.delete")}
                      cancelText={t("common.cancel")}
                      okButtonProps={{ danger: true }}
                      onConfirm={() => onDeleteRow(rows[index]?.meta)}
                    >
                      <Button
                        size="small"
                        type="link"
                        danger
                        disabled={!rows[index]?.meta?.row_id}
                      >
                        {t("apps.deleteRow")}
                      </Button>
                    </Popconfirm>
                  </>
                )}
              </Space>
            ),
          },
        ]}
      />
    </div>
  );
}
