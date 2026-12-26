import type { AgentArtifact } from "../../core/api/artifacts";

/** File categories used by the "本会话文件" drawer. */
export type ArtifactKind = "doc" | "sheet" | "image" | "media" | "other";
export type ArtifactFilter = "all" | ArtifactKind;

export const ARTIFACT_KIND_ORDER: readonly ArtifactKind[] = [
  "doc",
  "sheet",
  "image",
  "media",
  "other",
];

export const ARTIFACT_KIND_LABEL: Record<ArtifactKind, string> = {
  doc: "文档",
  sheet: "表格",
  image: "图片",
  media: "音视频",
  other: "其他",
};

const KIND_EXTENSIONS: Record<ArtifactKind, readonly string[]> = {
  doc: [
    "pdf",
    "doc",
    "docx",
    "txt",
    "md",
    "markdown",
    "rtf",
    "odt",
    "pages",
    "epub",
    "ppt",
    "pptx",
    "key",
    "odp",
    "tex",
  ],
  sheet: ["csv", "tsv", "xls", "xlsx", "xlsm", "ods", "numbers"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic", "heif", "tif", "tiff", "ico"],
  media: [
    "mp4",
    "mov",
    "webm",
    "m4v",
    "avi",
    "mkv",
    "mp3",
    "wav",
    "m4a",
    "aac",
    "ogg",
    "flac",
    "aiff",
    "wma",
  ],
  other: [],
};

const EXTENSION_KIND = new Map<string, ArtifactKind>();
for (const kind of ARTIFACT_KIND_ORDER) {
  for (const extension of KIND_EXTENSIONS[kind]) {
    EXTENSION_KIND.set(extension, kind);
  }
}

/** Classify by the last extension; unknown / hidden files fall back to 其他. */
export function artifactKind(name: string): ArtifactKind {
  const base = name.split(/[\\/]/).filter(Boolean).pop() ?? name;
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 ? base.slice(dot + 1).trim().toLowerCase() : "";
  return EXTENSION_KIND.get(extension) ?? "other";
}

export function queryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/　/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export interface ArtifactSection {
  kind: ArtifactKind;
  title: string;
  data: AgentArtifact[];
}

export interface ArtifactView {
  /** Every artifact in the drawer, regardless of search/filter. */
  total: number;
  /** Per-category counts after the search query, before the category filter. */
  counts: Record<ArtifactFilter, number>;
  sections: ArtifactSection[];
}

/**
 * Build the drawer's sectioned view. API order is preserved inside a section
 * (the server already returns newest first), and empty sections are dropped.
 */
export function buildArtifactView(
  items: readonly AgentArtifact[],
  query: string,
  filter: ArtifactFilter,
): ArtifactView {
  const terms = queryTerms(query);
  const counts: Record<ArtifactFilter, number> = {
    all: 0,
    doc: 0,
    sheet: 0,
    image: 0,
    media: 0,
    other: 0,
  };
  const buckets = new Map<ArtifactKind, AgentArtifact[]>();

  for (const item of items) {
    if (terms.length > 0) {
      const haystack = `${item.name} ${item.path}`.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) {
        continue;
      }
    }
    const kind = artifactKind(item.name || item.path);
    counts.all += 1;
    counts[kind] += 1;
    if (filter !== "all" && filter !== kind) {
      continue;
    }
    const bucket = buckets.get(kind);
    if (bucket) {
      bucket.push(item);
    } else {
      buckets.set(kind, [item]);
    }
  }

  const sections = ARTIFACT_KIND_ORDER.filter((kind) => buckets.has(kind)).map(
    (kind) => ({
      kind,
      title: ARTIFACT_KIND_LABEL[kind],
      data: buckets.get(kind) ?? [],
    }),
  );

  return { total: items.length, counts, sections };
}
