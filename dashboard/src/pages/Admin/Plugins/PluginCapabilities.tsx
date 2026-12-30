import { Wrench } from "lucide-react";
import { Tag } from "antd";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import type {
  InstalledPlugin,
  PluginAppItem,
} from "../../../api/modules/plugins";
import { CopyableResourceId } from "../../../components/CopyableResourceId";
import { PluginAppIcon } from "./PluginAppCover";
import { formatPluginCounts } from "./pluginCounts";
import styles from "./index.module.less";

type PluginTool = NonNullable<InstalledPlugin["tools"]>[number];

/** Installed-plugin contributions: counts, then the tool & app lists when present. */
export function PluginCapabilities({
  tools,
  skills,
  hooks,
  uiWindows,
  apps,
}: {
  tools?: PluginTool[] | null;
  skills?: string[] | null;
  hooks?: number | null;
  uiWindows?: number | null;
  apps?: PluginAppItem[] | null;
}) {
  const { t } = useTranslation();
  const summary = formatPluginCounts(
    {
      tools: tools ?? undefined,
      skills: skills ?? undefined,
      hooks: hooks ?? undefined,
      ui_windows: uiWindows ?? 0,
      apps: apps ?? undefined,
    },
    t,
  );
  const listed = tools ?? [];
  const listedApps = apps ?? [];
  if (!summary) return null;

  return (
    <section className={styles.drawerSection}>
      <h4 className={styles.drawerSectionTitle}>{t("plugins.provides")}</h4>
      <p className={styles.capabilitySummary}>{summary}</p>
      {listed.length > 0 || listedApps.length > 0 ? (
        <div className={styles.detailTools}>
          {listed.map((tool) => (
            <div key={tool.name} className={styles.detailToolItem}>
              <span className={styles.detailToolIcon} aria-hidden>
                <Wrench size={15} />
              </span>
              <div className={styles.detailToolMeta}>
                <div className={styles.detailToolName}>{tool.name}</div>
                {tool.description ? (
                  <div className={styles.detailToolDesc}>
                    {tool.description}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          {listedApps.map((app) => (
            <div key={app.key} className={styles.detailToolItem}>
              <span className={styles.detailToolIcon} aria-hidden>
                <PluginAppIcon app={app} size={16} />
              </span>
              <div className={styles.detailToolMeta}>
                <div className={styles.detailToolName}>
                  <Link
                    to={`/apps/${encodeURIComponent(
                      app.plugin_id,
                    )}/${encodeURIComponent(app.app_id)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {app.name} ↗
                  </Link>
                </div>
                {app.description ? (
                  <div className={styles.detailToolDesc}>{app.description}</div>
                ) : null}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    marginTop: 2,
                  }}
                >
                  <Tag style={{ marginInlineEnd: 0 }}>{app.mode}</Tag>
                  <CopyableResourceId
                    inline
                    label={t("plugins.colPermission")}
                    value={app.permission}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
