import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Empty, Input, Table, Tag, Typography } from "antd";
import { Search, Store } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";

import {
  pluginsApi,
  type InstalledPlugin,
  type PluginAppItem,
} from "../../../api/modules/plugins";
import { CopyableResourceId } from "../../../components/CopyableResourceId";
import { resolvePluginAppLabel } from "../../../layouts/sidebarNav";
import { PluginAppCover } from "./PluginAppCover";
import { PluginIconView } from "./PluginIconView";
import styles from "./index.module.less";

const { Text } = Typography;

interface PanelRow {
  plugin: InstalledPlugin;
  app: PluginAppItem;
}

/**
 * Cross-plugin inventory of every plugin panel contributed by installed
 * plugins (enabled or not). Read-only: copy the permission key, open the
 * panel; granting access stays in Users → permissions.
 */
export function PluginPanelsPanel() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const [, setSearchParams] = useSearchParams();
  const [plugins, setPlugins] = useState<InstalledPlugin[] | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let alive = true;
    void pluginsApi
      .list()
      .then((rows) => {
        if (alive) setPlugins(rows);
      })
      .catch(() => {
        if (alive) setPlugins([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const rows = useMemo<PanelRow[]>(
    () =>
      (plugins ?? []).flatMap((plugin) =>
        (plugin.apps ?? []).map((app) => ({ plugin, app })),
      ),
    [plugins],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(({ plugin, app }) =>
      [
        resolvePluginAppLabel(app, locale),
        app.name,
        app.app_id,
        app.description,
        plugin.name,
        plugin.id,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [rows, query, locale]);

  const columns = [
    {
      title: t("plugins.colApp", "App"),
      key: "app",
      render: (_: unknown, row: PanelRow) => (
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 10,
            minWidth: 0,
          }}
        >
          <PluginAppCover app={row.app} size={32} tile />
          <span
            style={{
              display: "inline-flex",
              flexDirection: "column",
              gap: 2,
              minWidth: 0,
            }}
          >
            <span style={{ fontWeight: 600 }}>
              {resolvePluginAppLabel(row.app, locale)}
            </span>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.app.app_id}
            </Text>
          </span>
        </span>
      ),
    },
    {
      title: t("plugins.colPlugin", "Plugin"),
      key: "plugin",
      render: (_: unknown, row: PanelRow) => (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <PluginIconView icon={row.plugin.icon} size={20} />
          <span>{row.plugin.name || row.plugin.id}</span>
        </span>
      ),
    },
    {
      title: t("plugins.colStatus", "Status"),
      key: "status",
      width: 120,
      render: (_: unknown, row: PanelRow) =>
        row.plugin.enabled === false ? (
          <Tag color="default" bordered={false}>
            {t("plugins.pluginDisabled", "Plugin disabled")}
          </Tag>
        ) : (
          <Tag color="success" bordered={false}>
            {t("plugins.colEnabled", "Enabled")}
          </Tag>
        ),
    },
    {
      title: t("plugins.colMode", "Mode"),
      key: "mode",
      width: 90,
      render: (_: unknown, row: PanelRow) => <Tag>{row.app.mode}</Tag>,
    },
    {
      title: t("plugins.colPermission", "Permission key"),
      key: "permission",
      render: (_: unknown, row: PanelRow) => (
        <CopyableResourceId
          inline
          valueOnly
          label={t("plugins.colPermission", "Permission key")}
          value={row.app.permission}
        />
      ),
    },
    {
      title: t("plugins.colActions", "Actions"),
      key: "actions",
      width: 90,
      render: (_: unknown, row: PanelRow) =>
        row.plugin.enabled === false ? (
          <Text type="secondary">
            {t("plugins.pluginDisabled", "Plugin disabled")}
          </Text>
        ) : (
          <Link
            to={`/apps/${encodeURIComponent(
              row.app.plugin_id,
            )}/${encodeURIComponent(row.app.app_id)}`}
            target="_blank"
            rel="noreferrer"
          >
            {t("plugins.openPanel", "Open")} ↗
          </Link>
        ),
    },
  ];

  return (
    <div className={styles.panel}>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={t("plugins.panelAccessHint")}
      />
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <Input
            allowClear
            size="small"
            prefix={<Search size={14} />}
            placeholder={t(
              "plugins.searchPlaceholder",
              "Search plugins by name or ID",
            )}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 220 }}
          />
        </div>
      </div>
      <div className={styles.listScroll}>
        {plugins !== null && rows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className={styles.emptyWithAction}>
                <div>
                  {t(
                    "plugins.panelEmpty",
                    "Installed plugins don't provide any plugin panels yet.",
                  )}
                </div>
                <Button
                  type="primary"
                  icon={<Store size={16} />}
                  onClick={() =>
                    setSearchParams({ tab: "market" }, { replace: true })
                  }
                >
                  {t("plugins.goToMarket")}
                </Button>
              </div>
            }
          />
        ) : (
          <Table
            size="small"
            rowKey={(row) => `${row.app.plugin_id}:${row.app.app_id}`}
            loading={plugins === null}
            columns={columns}
            dataSource={filtered}
            pagination={false}
            scroll={{ x: 860 }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t("plugins.searchEmpty", "No matching plugins")}
                />
              ),
            }}
          />
        )}
      </div>
    </div>
  );
}
