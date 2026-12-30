import { useMemo } from "react";
import type { CSSProperties } from "react";
import { Input } from "antd";
import { AppWindow, ArrowUpRight, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { appPreviewPath, type AppSummary } from "../../api/modules/apps";
import { usePreviewImage } from "../../hooks/usePreviewImage";
import { appCoverTint } from "../../utils/appCoverTint";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import styles from "./index.module.less";

interface Props {
  apps: AppSummary[];
  timeZone: string;
  query: string;
  onQueryChange: (query: string) => void;
  onOpen: (appId: string) => void;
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
      style={{ "--app-tint": appCoverTint(app.app_id) } as CSSProperties}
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

/** Every MiniApp the caller can access: the catalog at /miniapps/all. */
export default function AllAppsGallery({
  apps,
  timeZone,
  query,
  onQueryChange,
  onOpen,
}: Props) {
  const { t } = useTranslation();

  const queryText = query.trim().toLowerCase();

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

  const emptyText = queryText
    ? t("apps.all.searchEmpty", "No matching apps")
    : t("apps.empty", "No MiniApps yet.");

  return (
    <div
      className={`${styles.boardGallery} ${styles.appsCatalog}`}
      data-testid="all-apps-gallery"
    >
      <div className={styles.appsCatalogToolbar}>
        <Input
          allowClear
          prefix={<Search size={14} />}
          className={styles.appsCatalogSearch}
          placeholder={t("apps.all.searchPlaceholder", "Search apps")}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          data-testid="app-catalog-search"
        />
      </div>
      {filteredApps.length > 0 ? (
        <section className={styles.appsCatalogSection} data-testid="miniapp-section">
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
