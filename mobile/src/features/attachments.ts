import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";

import { AgentsApi } from "../core/api/agents";
import type { HttpClient } from "../core/api/http";
import type { TurnAttachment, UploadResult } from "../core/api/types";
import { attachmentUrl } from "../core/chat/attachments";

/** One file chosen from the system picker, before it is uploaded. */
export interface PickedAttachment {
  uri: string;
  filename: string;
  mime_type?: string;
  size?: number;
  kind: "image" | "file";
}

function imageFilename(asset: ImagePicker.ImagePickerAsset, index: number): string {
  if (asset.fileName) {
    return asset.fileName;
  }
  const extension = asset.mimeType?.split("/")[1] || "jpg";
  return `photo-${Date.now()}-${index}.${extension === "jpeg" ? "jpg" : extension}`;
}

/** Pick images from the photo library or take one with the camera. */
export async function pickImages(
  source: "library" | "camera",
): Promise<PickedAttachment[]> {
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      throw new Error("需要相机权限");
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      quality: 0.85,
    });
    if (result.canceled) {
      return [];
    }
    return result.assets.map((asset, index) => ({
      uri: asset.uri,
      filename: imageFilename(asset, index),
      mime_type: asset.mimeType || "image/jpeg",
      size: asset.fileSize,
      kind: "image",
    }));
  }

  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new Error("需要相册权限");
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    selectionLimit: 4,
    quality: 0.85,
  });
  if (result.canceled) {
    return [];
  }
  return result.assets.map((asset, index) => ({
    uri: asset.uri,
    filename: imageFilename(asset, index),
    mime_type: asset.mimeType || "image/jpeg",
    size: asset.fileSize,
    kind: "image",
  }));
}

/** Pick arbitrary documents; image documents still render as thumbnails. */
export async function pickDocuments(): Promise<PickedAttachment[]> {
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled) {
    return [];
  }
  return result.assets.map((asset) => ({
    uri: asset.uri,
    filename: asset.name || "附件",
    mime_type: asset.mimeType,
    size: asset.size,
    kind: asset.mimeType?.startsWith("image/") ? "image" : "file",
  }));
}

/** Upload one pick into the agent workspace; returns the wire attachment. */
export async function uploadPickedAttachment(
  httpClient: HttpClient,
  agentId: string,
  picked: PickedAttachment,
  signal?: AbortSignal,
): Promise<UploadResult> {
  const file = new File(picked.uri);
  return new AgentsApi(httpClient).upload(agentId, file, {
    filename: picked.filename,
    signal,
  });
}

function safeFilename(filename: string | undefined, fallback: string): string {
  const base = (filename || fallback).replace(/[\\/:*?"<>|]/g, "_").slice(-96);
  return `octop-${Date.now()}-${base || "attachment"}`;
}

function downloadCandidates(
  attachment: TurnAttachment,
  agentId: string,
  baseUrl: string,
): string[] {
  const urls: string[] = [];
  const direct = attachmentUrl(baseUrl, attachment.url);
  if (direct) {
    urls.push(direct);
  }
  if (attachment.workspace_path) {
    for (const fromWorkspace of ["true", "false"]) {
      urls.push(
        `${baseUrl.replace(/\/+$/, "")}/api/agents/${encodeURIComponent(
          agentId,
        )}/workspace/download?path=${encodeURIComponent(
          attachment.workspace_path,
        )}&from_workspace=${fromWorkspace}`,
      );
    }
  }
  return [...new Set(urls)];
}

async function writeDataUrl(dataUrl: string, filename: string): Promise<File> {
  const response = await fetch(dataUrl);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const file = new File(Paths.cache, filename);
  file.write(bytes);
  return file;
}

/**
 * Download an agent/user file with the session's auth and hand it to the OS
 * (preview sheet first, share sheet as fallback).
 */
export async function openAttachmentFile({
  attachment,
  agentId,
  baseUrl,
  token,
}: {
  attachment: TurnAttachment;
  agentId: string;
  baseUrl: string;
  token: string | null;
}): Promise<void> {
  const name = safeFilename(attachment.filename, attachment.type || "file");
  const candidates = downloadCandidates(attachment, agentId, baseUrl);
  if (candidates.length === 0) {
    throw new Error("无法定位该文件");
  }
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};

  let downloaded: File | null = null;
  let lastError: unknown = null;
  for (const url of candidates) {
    try {
      downloaded = url.startsWith("data:")
        ? await writeDataUrl(url, name)
        : await File.downloadFileAsync(url, new File(Paths.cache, name), {
            headers,
            idempotent: true,
          });
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!downloaded) {
    throw lastError instanceof Error ? lastError : new Error("文件下载失败");
  }

  try {
    if (await File.canPreview(downloaded)) {
      await File.preview(downloaded);
      return;
    }
  } catch {
    // Fall through to the share sheet.
  }
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(downloaded.uri, {
      ...(attachment.media_type ? { mimeType: attachment.media_type } : {}),
      dialogTitle: attachment.filename || name,
    });
    return;
  }
  throw new Error("系统无法打开该文件");
}
