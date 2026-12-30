import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { Input } from "antd";
import { AppWindow, ArrowUpRight, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { appPreviewPath, type AppSummary } from "../../api/modules/apps";
import type { PluginAppItem } from "../../api/modules/plugins";
import { usePreviewImage } from "../../hooks/usePreviewImage";
import {
  renderPluginAppIcon,
  resolvePluginAppLabel,
} from "../../layouts/sidebarNav";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { PluginIconView } from "../Admin/Plugins/PluginIconView";
import styles from "./index.module.less";

interface Props {
  apps: AppSummary[];
  pluginApps: PluginAppItem[];
  timeZone: string;
  onOpen: (appId: string) => void;
  onOpenPluginApp: (app: PluginAppItem) => void;
}

type Source = "all" | "miniapps" | "plugin_apps";

function hashText(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function coverTint(appId: string): string {
  const hue = hashText(appId) % 360;
  return `linear-gradient(145deg, hsl(${hue} 76% 60%), hsl(${
    (hue + 42) % 360
  } 70% 46%))`;
}

function AllAppCover({ app }: { app: AppSummary }) {
  const url = usePreviewImage(
    app.has_preview ? appPreviewPath(app.app_id) : null,
  );
  if (url) {
    return (
      <img
        className={styles.allAppsCoverImage}
        src={url}
        alt=""
        draggable={false}
      />
    );
  }
  return (
    <span
      className={styles.allAppsCoverFallback}
      style={{ "--app-tint": coverTint(app.app_id) } as CSSProperties}
    >
      <span className={styles.allAppsCoverMark}>
        {Array.from(app.name.trim())[0]?.toUpperCase() ?? "?"}
      </span>
      <span className={styles.allAppsCoverAgent}>
        {app.agent_name || app.agent_id}
      </span>
    </span>
  );
}

function isImageIcon(icon: string): boolean {
  if (!icon) return false;
  if (/^(https?:|\/|data:image\/)/i.test(icon)) return true;
  return /\.(svg|png|jpe?g|webp|gif)$/i.test(icon) || icon.includes("/");
}

function PluginAppCover({ app }: { app: PluginAppItem }) {
  const raw = (app.icon ?? "").trim();
  if (isImageIcon(raw)) {
    const src = /^(https?:|\/|data:image\/)/i.test(raw)
      ? raw
      : `${app.asset_base_url.replace(/\/+$/, "")}/${raw.replace(/^\/+/, "")}`;
    return (
      <span className={styles.pluginAppCover}>
        <PluginIconView icon={src} size={30} />
      </span>
    );
  }
  return (
    <span className={styles.pluginAppCover}>
      {renderPluginAppIcon(raw || "blocks", 30)}
    </span>
  );
}

/** Unified catalog of every app the caller can access: MiniApps + plugin apps. */
export default function AllAppsGallery({
  apps,
  pluginApps,
  timeZone,
  onOpen,
  onOpenPluginApp,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const [source, setSource] = useState<Source>("all");
  const [query, setQuery] = useState("");

  const queryText = query.trim().toLowerCase();

  const pluginLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const app of pluginApps) {
      map.set(
        `${app.plugin_id}:${app.app_id}`,
        resolvePluginAppLabel(app, locale),
      );
    }
    return map;
  }, [pluginApps, locale]);

  const filteredApps = useMemo(() => {
    if (!queryText) return apps;
    return apps.filter((app) =>
      [app.name, app.description, app.agent_name, app.agent_id]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(queryText),
    );
  }, [apps, queryText]);

  const filteredPluginApps = useMemo(() => {
    if (!queryText) return pluginApps;
    return pluginApps.filter((app) => {
      const label = pluginLabelById.get(`${app.plugin_id}:${app.app_id}`) ?? "";
      return [label, app.name, app.description, app.plugin_id, app.app_id]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(queryText);
    });
  }, [pluginApps, pluginLabelById, queryText]);

  const sources: { key: Source; label: string; count: number }[] = [
    {
      key: "all",
      label: t("apps.all.sourceAll", "All"),
      count: apps.length + pluginApps.length,
    },
    {
      key: "miniapps",
      label: t("apps.all.sourceMiniapps", "MiniApps"),
      count: apps.length,
    },
    {
      key: "plugin_apps",
      label: t("apps.all.sourcePluginApps", "Plugin apps"),
      count: pluginApps.length,
    },
  ];

  const showMini = source !== "plugin_apps" && filteredApps.length > 0;
  const showPlugin = source !== "miniapps" && filteredPluginApps.length > 0;
  const emptyText = queryText
    ? t("apps.all.searchEmpty", "No matching apps")
    : source === "plugin_apps"
      ? t("apps.all.pluginEmpty", "No plugin apps available.")
      : t("apps.empty", "No MiniApps yet.");

  return (
    <div
      className={`${styles.boardGallery} ${styles.appsCatalog}`}
      data-testid="all-apps-gallery"
    >
      <div className={styles.appsCatalogToolbar}>
        <div
          className={styles.appsSourceTabs}
          role="tablist"
          aria-label={t("apps.all.sourceLabel", "Source")}
        >
          {sources.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={source === item.key}
              className={`${styles.appsSourceTab} ${
                source === item.key ? styles.appsSourceTabActive : ""
              }`}
              data-testid={`app-source-${item.key}`}
              onClick={() => setSource(item.key)}
            >
              {item.label}
              <span className={styles.appsSourceTabCount}>{item.count}</span>
            </button>
          ))}
        </div>
        <Input
          allowClear
          prefix={<Search size={14} />}
          className={styles.appsCatalogSearch}
          placeholder={t("apps.all.searchPlaceholder", "Search apps")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          data-testid="app-catalog-search"
        />
      </div>
      {showMini || showPlugin ? (
        <>
          {showMini && (
            <section
              className={styles.appsCatalogSection}
              data-testid="miniapp-section"
            >
              {source === "all" && (
                <h3 className={styles.appsCatalogSectionTitle}>
                  {t("apps.all.sectionMiniapps", "My MiniApps")}
                </h3>
              )}
              <div className={styles.boardGalleryGrid}>
                {filteredApps.map((app) => (
                  <button
                    key={app.app_id}
                    type="button"
                    className={`${styles.boardGalleryCard} ${styles.allAppsCard}`}
                    data-testid="all-apps-card"
                    onClick={() => onOpen(app.app_id)}
                  >
                    <span className={styles.boardGalleryCover}>
                      <AllAppCover app={app} />
                      <span className={styles.boardGalleryOpen} aria-hidden>
                        <ArrowUpRight size={14} />
                      </span>
                    </span>
                    <span className={styles.boardGalleryBody}>
                      <span className={styles.boardGalleryTitleRow}>
                        <span className={styles.boardGalleryTitle}>
                          {app.name}
                        </span>
                        {app.permission !== "edit_structure" && (
                          <span className={styles.boardGalleryItemCount}>
                            {app.permission === "edit_data"
                              ? t("apps.editData", "Can append rows")
                              : t("apps.viewOnly", "View only")}
                          </span>
                        )}
                      </span>
                      <span className={styles.boardGalleryDescription}>
                        {app.description || "—"}
                      </span>
                      <span
                        className={`${styles.boardGalleryMeta} ${styles.allAppsMeta}`}
                      >
                        <span className={styles.allAppsMetaAgent}>
                          <AppWindow size={11} />
                          {app.agent_name || app.agent_id}
                        </span>
                        <span>
                          {t("apps.rows", "{{count}} rows", {
                            count: app.row_count,
                          })}
                        </span>
                        <span>
                          {formatServerDateTime(app.updated_at, timeZone)}
                        </span>
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {showPlugin && (
            <section
              className={styles.appsCatalogSection}
              data-testid="plugin-app-section"
            >
              {source === "all" && (
                <h3 className={styles.appsCatalogSectionTitle}>
                  {t("apps.all.sectionPluginApps", "Plugin apps")}
                </h3>
              )}
              <div className={styles.boardGalleryGrid}>
                {filteredPluginApps.map((app) => {
                  const href = `/apps/${encodeURIComponent(
                    app.plugin_id,
                  )}/${encodeURIComponent(app.app_id)}`;
                  const label =
                    pluginLabelById.get(`${app.plugin_id}:${app.app_id}`) ??
                    app.name;
                  return (
                    <a
                      key={`${app.plugin_id}:${app.app_id}`}
                      href={href}
                      className={`${styles.boardGalleryCard} ${styles.allAppsCard}`}
                      data-testid="plugin-app-card"
                      onClick={(event) => {
                        if (
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey ||
                          event.button !== 0
                        ) {
                          return;
                        }
                        event.preventDefault();
                        onOpenPluginApp(app);
                      }}
                    >
                      <span className={styles.boardGalleryCover}>
                        <PluginAppCover app={app} />
                        <span className={styles.boardGalleryOpen} aria-hidden>
                          <ArrowUpRight size={14} />
                        </span>
                      </span>
                      <span className={styles.boardGalleryBody}>
                        <span className={styles.boardGalleryTitleRow}>
                          <span className={styles.boardGalleryTitle}>
                            {label}
                          </span>
                        </span>
                        <span className={styles.boardGalleryDescription}>
                          {app.description ||
                            t("apps.all.pluginNoDescription", "No description")}
                        </span>
                        <span
                          className={`${styles.boardGalleryMeta} ${styles.allAppsMeta}`}
                        >
                          <span className={styles.allAppsMetaAgent}>
                            <AppWindow size={11} />
                            {app.plugin_id}
                          </span>
                        </span>
                      </span>
                    </a>
                  );
                })}
              </div>
            </section>
          )}
        </>
      ) : (
        <div
          className={styles.appsCatalogEmpty}
          data-testid="apps-catalog-empty"
        >
          {emptyText}
        </div>
      )}
    </div>
  );
}
