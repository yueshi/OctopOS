import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";

import type { TurnAttachment } from "../../core/api/types";
import { attachmentUrl } from "../../core/chat/attachments";
import { useAuth } from "../../features/auth";
import { openAttachmentFile } from "../../features/attachments";
import { color, radius } from "../../theme";

function iconFor(type: TurnAttachment["type"]): keyof typeof Ionicons.glyphMap {
  if (type === "video") {
    return "videocam-outline";
  }
  if (type === "audio") {
    return "musical-notes-outline";
  }
  return "document-text-outline";
}

function labelFor(attachment: TurnAttachment): string {
  return attachment.filename || attachment.workspace_path.split("/").pop() || "附件";
}

/** Short type label for file chips: `PDF`, `PNG`, … — never the raw MIME. */
function metaFor(attachment: TurnAttachment): string {
  const extension = /\.([a-z0-9]{1,6})$/i.exec(labelFor(attachment))?.[1];
  if (extension) {
    return extension.toUpperCase();
  }
  const subtype = attachment.media_type?.split("/")[1]?.split("+")[0];
  return subtype && subtype !== "octet-stream" ? subtype.toUpperCase() : "文件";
}

function formatSeconds(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0:00";
  }
  const total = Math.floor(value);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Inline, authenticated video with native controls. */
function InlineVideo({
  uri,
  headers,
}: {
  uri: string;
  headers?: Record<string, string>;
}) {
  const source = useMemo(
    () => ({ uri, ...(headers ? { headers } : {}) }),
    [uri, headers],
  );
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
  });
  return (
    <VideoView
      player={player}
      style={styles.video}
      nativeControls
      contentFit="contain"
    />
  );
}

/**
 * Image thumbnail that tries the primary preview URL and then sandbox-relative
 * fallbacks (`temp/…`) before giving up. History media paths often point at a
 * tool container path that only resolves under the agent's temp directory.
 */
function AttachmentThumbnail({
  attachment,
  baseUrl,
  headers,
  size,
  onOpen,
}: {
  attachment: TurnAttachment;
  baseUrl: string;
  headers?: Record<string, string>;
  size: number;
  onOpen: (url: string, headers?: Record<string, string>) => void;
}) {
  const candidates = useMemo(() => {
    const urls = [attachment.url, ...(attachment.fallback_urls ?? [])]
      .map((url) => attachmentUrl(baseUrl, url))
      .filter((url) => url.length > 0);
    return [...new Set(urls)];
  }, [attachment.url, attachment.fallback_urls, baseUrl]);
  const [index, setIndex] = useState(0);
  const local = attachment.local_uri;

  const dims = { width: size, height: size };
  if (local) {
    return (
      <Pressable onPress={() => onOpen(local)}>
        <Image
          source={{ uri: local }}
          style={[styles.thumb, dims]}
          contentFit="cover"
        />
      </Pressable>
    );
  }
  const url = candidates[index];
  if (!url) {
    return (
      <View style={[styles.brokenThumb, dims]}>
        <Ionicons name="image-outline" size={22} color={color.faint} />
      </View>
    );
  }
  return (
    <Pressable onPress={() => onOpen(url, headers)}>
      <Image
        source={{ uri: url, ...(headers ? { headers } : {}) }}
        style={[styles.thumb, dims]}
        contentFit="cover"
        onError={() => setIndex((value) => value + 1)}
      />
    </Pressable>
  );
}

/** Compact audio player: play/pause, progress bar and elapsed time. */
function InlineAudio({
  uri,
  headers,
  filename,
}: {
  uri: string;
  headers?: Record<string, string>;
  filename: string;
}) {
  const source = useMemo(
    () => ({ uri, ...(headers ? { headers } : {}) }),
    [uri, headers],
  );
  const player = useAudioPlayer(source);
  const status = useAudioPlayerStatus(player);
  const duration = status.duration > 0 ? status.duration : 0;
  const progress =
    duration > 0 ? Math.min(1, status.currentTime / duration) : 0;
  return (
    <View style={styles.audioChip}>
      <Pressable
        style={styles.audioPlay}
        onPress={() => {
          if (status.playing) {
            player.pause();
          } else {
            player.play();
          }
        }}
        accessibilityLabel={status.playing ? "暂停音频" : "播放音频"}
      >
        <Ionicons
          name={status.playing ? "pause" : "play"}
          size={16}
          color={color.white}
        />
      </Pressable>
      <View style={styles.audioBody}>
        <Text style={styles.audioName} numberOfLines={1}>
          {filename}
        </Text>
        <View style={styles.audioTrack}>
          <View style={[styles.audioProgress, { width: `${progress * 100}%` }]} />
        </View>
      </View>
      <Text style={styles.audioTime}>{formatSeconds(status.currentTime)}</Text>
    </View>
  );
}

/**
 * Attachments inside a chat bubble. Images render as authenticated thumbnails
 * (local pick URIs while optimistic) and open in a full-screen viewer; every
 * other file downloads through the API and hands off to the OS.
 */
export function AttachmentList({
  attachments,
  agentId,
}: {
  attachments: readonly TurnAttachment[];
  agentId: string;
}) {
  const { baseUrl, token } = useAuth();
  const [viewer, setViewer] = useState<{ url: string; headers?: Record<string, string> } | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  // Stable identity: video/audio players re-create their source when the
  // headers object changes, and chat bubbles re-render on every token.
  const authHeaders = useMemo(
    () => (token ? { Authorization: `Bearer ${token}` } : undefined),
    [token],
  );

  if (attachments.length === 0) {
    return null;
  }

  // One image gets a large tile, two a pair, three or more a compact grid.
  const imageCount = attachments.filter((item) => item.type === "image").length;
  const imageSize = imageCount === 1 ? 200 : imageCount === 2 ? 148 : 104;

  const openFile = async (attachment: TurnAttachment, key: string) => {
    if (busy) {
      return;
    }
    setBusy(key);
    try {
      await openAttachmentFile({
        attachment,
        agentId,
        baseUrl: baseUrl ?? "",
        token,
      });
    } catch (err) {
      Alert.alert(
        "无法打开文件",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.row}>
      {attachments.map((attachment, index) => {
        const key = `${attachment.workspace_path}:${attachment.url ?? ""}:${index}`;
        const local = attachment.local_uri;
        const remote = baseUrl ? attachmentUrl(baseUrl, attachment.url) : "";
        const mediaUrl = local || remote;
        const headers = local ? undefined : authHeaders;
        if (attachment.type === "image") {
          return (
            <AttachmentThumbnail
              key={key}
              attachment={attachment}
              baseUrl={baseUrl ?? ""}
              headers={local ? undefined : authHeaders}
              size={imageSize}
              onOpen={(url, imageHeaders) =>
                setViewer({
                  url,
                  ...(imageHeaders ? { headers: imageHeaders } : {}),
                })
              }
            />
          );
        }
        if (attachment.type === "video" && mediaUrl) {
          return (
            <InlineVideo
              key={key}
              uri={mediaUrl}
              {...(headers ? { headers } : {})}
            />
          );
        }
        if (attachment.type === "audio" && mediaUrl) {
          return (
            <InlineAudio
              key={key}
              uri={mediaUrl}
              filename={labelFor(attachment)}
              {...(headers ? { headers } : {})}
            />
          );
        }
        const disabled = !attachment.url && !attachment.workspace_path;
        return (
          <Pressable
            key={key}
            disabled={disabled || busy !== null}
            onPress={() => void openFile(attachment, key)}
            style={[styles.fileChip, disabled ? styles.fileChipDisabled : null]}
            accessibilityLabel={`打开文件 ${labelFor(attachment)}`}
          >
            {busy === key ? (
              <ActivityIndicator size="small" color={color.teal} />
            ) : (
              <Ionicons
                name={iconFor(attachment.type)}
                size={20}
                color={color.teal}
              />
            )}
            <View style={styles.fileBody}>
              <Text style={styles.fileName} numberOfLines={1}>
                {labelFor(attachment)}
              </Text>
              <Text style={styles.fileMeta} numberOfLines={1}>
                {metaFor(attachment)}
              </Text>
            </View>
          </Pressable>
        );
      })}

      <Modal
        visible={viewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setViewer(null)}
      >
        <Pressable style={styles.viewerBackdrop} onPress={() => setViewer(null)}>
          {viewer ? (
            <Image
              source={{
                uri: viewer.url,
                ...(viewer.headers ? { headers: viewer.headers } : {}),
              }}
              style={styles.viewerImage}
              contentFit="contain"
            />
          ) : null}
          <Pressable
            style={styles.viewerClose}
            onPress={() => setViewer(null)}
            accessibilityLabel="关闭图片"
          >
            <Ionicons name="close" size={20} color={color.white} />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    flexWrap: "wrap",
    gap: 6,
  },
  thumb: {
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
  },
  video: {
    width: 220,
    height: 124,
    borderRadius: radius.control,
    backgroundColor: "#000",
    overflow: "hidden",
  },
  audioChip: {
    width: 236,
    maxWidth: "100%",
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  audioPlay: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.teal,
  },
  audioBody: { flex: 1, minWidth: 0 },
  audioName: { fontSize: 11.5, fontWeight: "500", color: color.ink },
  audioTrack: {
    marginTop: 5,
    height: 3,
    borderRadius: 2,
    backgroundColor: color.line,
    overflow: "hidden",
  },
  audioProgress: { height: "100%", borderRadius: 2, backgroundColor: color.teal },
  audioTime: { fontSize: 10, color: color.muted },
  fileChip: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.surfaceMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  fileChipDisabled: { opacity: 0.5 },
  brokenThumb: {
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.surfaceMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  fileBody: { flexShrink: 1, minWidth: 0 },
  fileName: { fontSize: 12, fontWeight: "500", color: color.ink },
  fileMeta: { marginTop: 1, fontSize: 10, color: color.muted },
  viewerBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.92)",
    alignItems: "center",
    justifyContent: "center",
  },
  viewerImage: { width: "100%", height: "80%" },
  viewerClose: {
    position: "absolute",
    top: 48,
    right: 20,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.16)",
  },
});
