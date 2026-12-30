import type { CSSProperties } from "react";

import type { PluginAppItem } from "../../../api/modules/plugins";
import { renderPluginAppIcon } from "../../../layouts/sidebarNav";
import { appCoverTint } from "../../../utils/appCoverTint";
import styles from "./PluginAppCover.module.less";
import { PluginIconView } from "./PluginIconView";

function isImageIcon(icon: string): boolean {
  if (!icon) return false;
  if (/^(https?:|\/|data:image\/)/i.test(icon)) return true;
  return /\.(svg|png|jpe?g|webp|gif)$/i.test(icon) || icon.includes("/");
}

function imageIconSrc(app: PluginAppItem, icon: string): string {
  if (/^(https?:|\/|data:image\/)/i.test(icon)) return icon;
  return `${app.asset_base_url.replace(/\/+$/, "")}/${icon.replace(/^\/+/, "")}`;
}

/** The panel's own icon: image path, emoji, or Lucide icon name. */
export function PluginAppIcon({
  app,
  size = 16,
}: {
  app: PluginAppItem;
  size?: number;
}) {
  const raw = (app.icon ?? "").trim();
  if (raw && isImageIcon(raw)) {
    return <PluginIconView icon={imageIconSrc(app, raw)} size={size} />;
  }
  return renderPluginAppIcon(raw || "blocks", size);
}

/**
 * Generated cover for a plugin panel: deterministic gradient tint + the
 * panel icon, or the panel's initial when the icon is the default `blocks`.
 * `tile` renders a fixed square thumbnail (admin tables); otherwise the
 * parent positions the cover (e.g. catalog cards).
 */
export function PluginAppCover({
  app,
  size = 44,
  caption,
  className,
  tile = false,
}: {
  app: PluginAppItem;
  /** Icon size; for `tile` it's the square's side. */
  size?: number;
  caption?: string;
  className?: string;
  tile?: boolean;
}) {
  const raw = (app.icon ?? "").trim();
  const isDefaultIcon = !raw || raw.toLowerCase() === "blocks";
  const iconSize = tile ? Math.round(size * 0.55) : size;
  return (
    <span
      className={`${styles.cover} ${tile ? styles.tile : ""} ${
        className ?? ""
      }`}
      style={
        {
          "--app-tint": appCoverTint(`${app.plugin_id}:${app.app_id}`),
          ...(tile ? { width: size, height: size } : null),
        } as CSSProperties
      }
    >
      <span
        className={styles.art}
        style={{ width: iconSize, height: iconSize }}
      >
        {isDefaultIcon ? (
          <span
            className={styles.mark}
            style={{ fontSize: Math.round(iconSize * 0.62) }}
          >
            {Array.from(app.name.trim())[0]?.toUpperCase() ?? "?"}
          </span>
        ) : (
          <PluginAppIcon app={app} size={iconSize} />
        )}
      </span>
      {caption ? <span className={styles.caption}>{caption}</span> : null}
    </span>
  );
}
