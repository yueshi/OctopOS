/**
 * Tool/stream attachment helpers. Pure data: convert a WS `attachment` frame
 * into the `TurnAttachment` shape the transcript renders, and reject URLs that
 * do not belong to the authenticated server.
 */

import { mediaPreviewPath } from '../api/attachments';
import type { TurnAttachment } from '../api/types';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sourceFromUrl(url: string): string {
  const query = url.indexOf('?');
  if (query < 0) {
    return '';
  }
  for (const part of url.slice(query + 1).split('&')) {
    const [rawKey, rawValue = ''] = part.split('=', 2);
    if (rawKey === 'source') {
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return '';
}

function kindOf(raw: string, mime: string): TurnAttachment['type'] {
  if (raw === 'image' || raw === 'video' || raw === 'audio') {
    return raw;
  }
  if (raw === 'file') {
    return mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? 'audio'
          : 'file';
  }
  return 'file';
}

/** Convert one live `{type:"attachment"}` frame; null when unusable. */
export function attachmentFromFrame(frame: unknown): TurnAttachment | null {
  const record = asRecord(frame);
  if (!record) {
    return null;
  }
  const mime = text(record.mime_type);
  const url = text(record.preview_url) || text(record.url);
  const data = text(record.data);
  const displayUrl =
    url || (data ? `data:${mime || 'application/octet-stream'};base64,${data}` : '');
  if (!displayUrl) {
    return null;
  }
  const path =
    text(record.path) || sourceFromUrl(url) || '';
  return {
    type: kindOf(text(record.kind), mime),
    workspace_path: path,
    ...(text(record.filename) ? { filename: text(record.filename) } : {}),
    ...(mime ? { media_type: mime } : {}),
    url: displayUrl,
  };
}

/** Same file mentioned twice (reconnect replay) must not duplicate. */
export function sameAttachment(
  first: TurnAttachment,
  second: TurnAttachment,
): boolean {
  if (first.url && second.url && first.url === second.url) {
    return true;
  }
  if (
    first.workspace_path &&
    second.workspace_path &&
    first.workspace_path === second.workspace_path &&
    (first.filename ?? '') === (second.filename ?? '')
  ) {
    return true;
  }
  return false;
}

/** Clean a history `edited_files` stamp (unknown JSON) into paths. */
export function editedFilesFrom(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (path): path is string => typeof path === 'string' && path.trim().length > 0,
    )
    .map((path) => path.trim());
}

const MEDIA_BLOCK_TYPES = new Set(['image', 'video', 'audio', 'file']);
const MEDIA_KEYS = [
  'content',
  'blocks',
  'items',
  'files',
  'images',
  'videos',
  'artifacts',
  'data',
  'result',
  'output',
] as const;

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;
const VIDEO_EXT = /\.(?:mp4|mov|webm|m4v)$/i;
const AUDIO_EXT = /\.(?:mp3|wav|m4a|aac|ogg|flac)$/i;

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || '';
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  m4v: 'video/x-m4v',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

function inferMime(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? '';
}

function typeFromMime(mime: string, name: string): TurnAttachment['type'] {
  if (mime.startsWith('image/') || IMAGE_EXT.test(name)) return 'image';
  if (mime.startsWith('video/') || VIDEO_EXT.test(name)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXT.test(name)) return 'audio';
  return 'file';
}

function serverRelative(value: string): boolean {
  return value.startsWith('/') || (!value.includes('://') && value.includes('/'));
}

/** Workspace/preview path for one media block; null for external URLs. */
function mediaUrlFor(
  agentId: string,
  raw: string,
  mime: string,
  type: TurnAttachment['type'],
): string {
  const value = raw.trim();
  if (!value) {
    return '';
  }
  if (value.startsWith('data:')) {
    return value;
  }
  if (value.startsWith('/api/') || value.startsWith('/p/')) {
    // Already an authenticated server URL (e.g. from a live attachment frame).
    return value;
  }
  if (value.startsWith('/')) {
    // Host-absolute tool output path (`/render/img/slide-01.jpg`), not an API
    // route; route it through the media preview endpoint instead of fetching
    // it as a path on the dashboard origin.
    return type === 'file' ? '' : mediaPreviewPath(agentId, value, mime);
  }
  if (value.includes('://')) {
    // file:// paths are workspace sources; other external hosts are rejected.
    if (value.startsWith('file://')) {
      return type === 'file' ? '' : mediaPreviewPath(agentId, value, mime);
    }
    return '';
  }
  return type === 'file' ? '' : mediaPreviewPath(agentId, value, mime);
}

function workspaceDownloadPath(agentId: string, path: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/workspace/download?path=${encodeURIComponent(
    path,
  )}&from_workspace=false`;
}

function attachmentFromMediaBlock(
  block: Record<string, unknown>,
  agentId: string,
): TurnAttachment | null {
  const source = asRecord(block.source);
  const preview = text(block.preview_url);
  const rawSource = source?.type === 'url' ? text(source.url) : '';
  const sourceData = source?.type === 'base64' ? text(source.data) : '';
  const mediaType =
    text(block.media_type) ||
    text(block.mime_type) ||
    text(source?.media_type) ||
    text(source?.mime_type);
  const path =
    text(block.path) ||
    text(block.workspace_path) ||
    text(block.file_path) ||
    text(block.output_path);
  const filename = text(block.filename) || text(block.name) || basename(path);
  const mime = mediaType || inferMime(filename) || inferMime(path);
  const kind = MEDIA_BLOCK_TYPES.has(text(block.type))
    ? (text(block.type) as TurnAttachment['type'])
    : typeFromMime(mime, filename || path);

  if (kind === 'image' && sourceData) {
    return {
      type: 'image',
      workspace_path: path,
      media_type: mime || 'image/png',
      ...(filename ? { filename } : {}),
      url: `data:${mime || 'image/png'};base64,${sourceData}`,
    };
  }

  const raw = preview || rawSource;
  const direct = mediaUrlFor(agentId, raw, mime, kind);
  const url =
    direct ||
    (path && kind !== 'file'
      ? mediaPreviewPath(agentId, path, mime)
      : path
        ? workspaceDownloadPath(agentId, path)
        : '');
  if (!url) {
    return null;
  }
  const fallback_urls = mediaFallbacks(agentId, [raw, path], mime, kind);
  return {
    type: kind,
    workspace_path:
      path ||
      (raw && !raw.includes('://') ? raw : '') ||
      sourceFromUrl(preview),
    ...(filename ? { filename } : {}),
    ...(mime ? { media_type: mime } : {}),
    ...(fallback_urls.length > 0 ? { fallback_urls } : {}),
    url,
  };
}

/**
 * Tool sandboxes often run with the agent `temp/` directory as cwd, so a
 * history path like `/render/img/slide-01.jpg` actually lives at
 * `temp/render/img/slide-01.jpg` in the workspace. Try that variant when the
 * primary preview URL 404s.
 */
function mediaFallbacks(
  agentId: string,
  candidates: (string | undefined)[],
  mime: string,
  type: TurnAttachment['type'],
): string[] {
  if (type === 'file') {
    return [];
  }
  const out: string[] = [];
  for (const candidate of candidates) {
    const value = (candidate ?? '').trim();
    if (!value.startsWith('/') || value.startsWith('/api/')) {
      continue;
    }
    out.push(mediaPreviewPath(agentId, `temp${value}`, mime));
  }
  return [...new Set(out)];
}

function collectMediaBlocks(
  value: unknown,
  out: Record<string, unknown>[],
  depth = 0,
): void {
  if (depth > 6) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectMediaBlocks(item, out, depth + 1);
    }
    return;
  }
  const record = asRecord(value);
  if (!record) {
    return;
  }
  const type = text(record.type);
  const preview = text(record.preview_url);
  if (
    MEDIA_BLOCK_TYPES.has(type) ||
    (preview && (text(record.filename) || text(record.path) || text(record.name)))
  ) {
    out.push(record);
    return;
  }
  for (const key of MEDIA_KEYS) {
    if (key in record) {
      collectMediaBlocks(record[key], out, depth + 1);
    }
  }
}

function textImagePaths(value: string): string[] {
  const paths: string[] = [];
  const patterns = [
    /(?:saved to|written to|file(?:\s+path)?[:\s]+)\s*([^\s()"'`]+\.(?:png|jpe?g|gif|webp|bmp|svg))/gi,
    /(file:\/\/[^\s()"'`]+\.(?:png|jpe?g|gif|webp|bmp|svg))/gi,
    /((?:\/|(?:inbound|outbound|output|tmp)\/)[^\s()"'`]+\.(?:png|jpe?g|gif|webp|bmp|svg))/gi,
  ];
  for (const pattern of patterns) {
    for (const match of value.matchAll(pattern)) {
      if (match[1]) {
        paths.push(match[1]);
      }
    }
  }
  return paths.slice(0, 4);
}

/**
 * Rebuild attachments from a persisted tool result.
 *
 * Live streams send `attachment` frames, but history only stores the tool
 * output. Structured media blocks (image/video/file JSON) and plain-text image
 * paths (`saved to outbound/shot.png`) are the two shapes tools actually emit.
 */
export function attachmentsFromToolOutput(
  output: unknown,
  agentId: string,
): TurnAttachment[] {
  if (!output || !agentId) {
    return [];
  }
  let parsed: unknown = output;
  if (typeof output === 'string') {
    const trimmed = output.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed[0] === '{' || trimmed[0] === '[') {
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        parsed = null;
      }
    } else {
      parsed = null;
    }
    if (parsed === null) {
      return dedupe(
        textImagePaths(output).map((path) => {
          const mime = inferMime(path) || 'image/*';
          const fallback_urls = mediaFallbacks(agentId, [path], mime, 'image');
          return {
            type: 'image' as const,
            workspace_path: path,
            filename: basename(path),
            media_type: mime,
            ...(fallback_urls.length > 0 ? { fallback_urls } : {}),
            url: mediaPreviewPath(agentId, path, mime),
          };
        }),
      );
    }
  }
  const blocks: Record<string, unknown>[] = [];
  collectMediaBlocks(parsed, blocks);
  const attachments: TurnAttachment[] = [];
  for (const block of blocks) {
    const attachment = attachmentFromMediaBlock(block, agentId);
    if (attachment) {
      attachments.push(attachment);
    }
  }
  return dedupe(attachments);
}

function dedupe(attachments: TurnAttachment[]): TurnAttachment[] {
  const out: TurnAttachment[] = [];
  for (const attachment of attachments) {
    if (!out.some((existing) => sameAttachment(existing, attachment))) {
      out.push(attachment);
    }
  }
  return out;
}

/**
 * Resolve an attachment URL against the API base. Only server-relative paths,
 * data URLs, and URLs on the configured base are renderable — tool output can
 * contain arbitrary external links, which must not be opened implicitly.
 */
export function attachmentUrl(
  baseUrl: string,
  url: string | undefined,
): string {
  const value = (url ?? '').trim();
  if (!value) {
    return '';
  }
  if (value.startsWith('data:')) {
    return value;
  }
  if (value.startsWith('/')) {
    return `${baseUrl.replace(/\/+$/, '')}${value}`;
  }
  const base = `${baseUrl.replace(/\/+$/, '')}/`;
  return value.startsWith(base) ? value : '';
}
