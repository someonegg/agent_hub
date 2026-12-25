import { readFile } from "node:fs/promises";
import { extname } from "node:path";

import type {
  FilePreviewKind,
  InlineFilePreviewKind,
  TextFilePreviewKind,
} from "../shared/api-contract.js";
import {
  isPreviewableUploadType,
  isUploadAudio,
  normalizeUploadMimeType,
} from "../shared/uploads.js";

export const PREVIEW_KINDS = new Set<FilePreviewKind>([
  "markdown",
  "json",
  "text",
  "audio",
  "video",
  "pdf",
  "image",
]);

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
};
const AUDIO_MIME_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
  ".opus": "audio/opus",
};
const VIDEO_MIME_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".ogv": "video/ogg",
};
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export const MAX_PREVIEW_BYTES = 1024 * 1024;

function previewKindForExtension(filename: string): FilePreviewKind | null {
  const extension = extname(filename).toLowerCase();
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (extension === ".json") return "json";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  if (extension in IMAGE_MIME_TYPES) return "image";
  if (extension in AUDIO_MIME_TYPES) return "audio";
  if (extension in VIDEO_MIME_TYPES) return "video";
  if (extension === ".pdf") return "pdf";
  return null;
}

export function previewKindCandidate(
  filename: string,
  fallbackMimeType?: string,
): FilePreviewKind | null {
  if (fallbackMimeType && isUploadAudio(fallbackMimeType)) return "audio";
  const byExtension = previewKindForExtension(filename);
  if (byExtension) return byExtension;
  if (fallbackMimeType && isPreviewableUploadType(fallbackMimeType)) return "image";
  return null;
}

export function isTextPreview(preview: FilePreviewKind | null): preview is TextFilePreviewKind {
  return preview === "markdown" || preview === "json" || preview === "text";
}

export function inlinePreviewMimeType(
  filename: string,
  preview: FilePreviewKind | null,
  fallbackMimeType?: string,
): string | null {
  const extension = extname(filename).toLowerCase();
  if (preview === "image") {
    return (
      IMAGE_MIME_TYPES[extension] ??
      (fallbackMimeType && isPreviewableUploadType(fallbackMimeType)
        ? normalizeUploadMimeType(fallbackMimeType)
        : null)
    );
  }
  if (preview === "audio") {
    return (
      (fallbackMimeType && isUploadAudio(fallbackMimeType)
        ? normalizeUploadMimeType(fallbackMimeType)
        : null) ??
      AUDIO_MIME_TYPES[extension] ??
      null
    );
  }
  if (preview === "video") return VIDEO_MIME_TYPES[extension] ?? null;
  if (preview === "pdf" && extension === ".pdf") return "application/pdf";
  return null;
}

export type DetectedFilePreview =
  | { preview: TextFilePreviewKind; content: string }
  | { preview: InlineFilePreviewKind | null; content: null };

export async function detectAndReadFilePreview(
  source: string,
  filename: string,
  size: number,
  fallbackMimeType?: string,
): Promise<DetectedFilePreview> {
  const candidate = previewKindCandidate(filename, fallbackMimeType);
  if (!isTextPreview(candidate)) return { preview: candidate, content: null };
  if (size > MAX_PREVIEW_BYTES) return { preview: null, content: null };
  const bytes = await readFile(source);
  if (bytes.includes(0)) return { preview: null, content: null };
  try {
    return { preview: candidate, content: utf8Decoder.decode(bytes) };
  } catch {
    return { preview: null, content: null };
  }
}

export async function detectFilePreview(
  source: string,
  filename: string,
  size: number,
  fallbackMimeType?: string,
): Promise<FilePreviewKind | null> {
  return (await detectAndReadFilePreview(source, filename, size, fallbackMimeType)).preview;
}
