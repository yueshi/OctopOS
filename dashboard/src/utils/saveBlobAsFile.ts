import { message } from "@/utils/antdMessage";

import { requestUpload } from "../api/request";
import i18n from "../i18n";
import { isDesktopShell } from "./desktopChrome";
import { shareDownloadLink } from "./downloadLink";
import { isInAppBrowser } from "./inAppBrowser";

function clickDownloadAnchor(blob: Blob, filename: string): void {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objUrl;
  a.download = filename || "download";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objUrl), 100);
}

function isLocalDownloadUnavailable(err: unknown): boolean {
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return message.includes("LOCAL_DOWNLOAD_UNAVAILABLE");
}

/**
 * Persist a blob as a user download.
 *
 * Wails WebView ignores ``<a download>``. On the desktop shell we POST the
 * bytes to Octop (loopback-only) so they land in the host Downloads folder.
 * In-app browsers (WeChat, …) refuse ``blob:`` downloads, so they get a
 * short-lived link to open in the system browser instead.
 */
export async function saveBlobAsFile(
  blob: Blob,
  filename: string,
): Promise<void> {
  const name = filename.trim() || "download";
  if (isDesktopShell()) {
    const body = new FormData();
    body.append("file", blob, name);
    try {
      await requestUpload("/downloads/local", body);
      message.success(i18n.t("common.savedToDownloads", "已保存到下载文件夹"));
      return;
    } catch (err) {
      // The desktop shell can point at a remote Octop: the server cannot
      // write to this computer's Downloads folder, so hand out a short-lived
      // download link instead of failing the download.
      if (!isLocalDownloadUnavailable(err)) throw err;
    }
    await shareDownloadLink(blob, name);
    return;
  }
  if (isInAppBrowser()) {
    await shareDownloadLink(blob, name);
    return;
  }
  clickDownloadAnchor(blob, name);
}
