import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";

import type {
  FilePreviewKind,
  FilePreviewResponse,
  TextFilePreviewKind,
} from "../../shared/api-contract.js";
import { HostingStore } from "./store.js";
import { ResourceValidationError } from "./validation-error.js";

const FILE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const PREVIEW_KINDS = new Set<FilePreviewKind>([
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

export interface HostedFileMetadata {
  id: string;
  filename: string;
  title: string;
  size: number;
  preview: FilePreviewKind | null;
  createdAt: string;
  url: string;
  downloadUrl: string;
}

function inside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

function isSafeFilename(name: string): boolean {
  if (!name.trim() || name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\\")) return false;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function resolveFilename(sourcePath: string, filename = basename(sourcePath)): string {
  if (!isSafeFilename(filename))
    throw new ResourceValidationError("Filename must be a valid single filename");
  return filename;
}

export function inlinePreviewMimeType(
  filename: string,
  preview: FilePreviewKind | null,
): string | null {
  const extension = extname(filename).toLowerCase();
  if (preview === "image") return IMAGE_MIME_TYPES[extension] ?? null;
  if (preview === "audio") return AUDIO_MIME_TYPES[extension] ?? null;
  if (preview === "video") return VIDEO_MIME_TYPES[extension] ?? null;
  if (preview === "pdf" && extension === ".pdf") return "application/pdf";
  return null;
}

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

function isTextPreview(preview: FilePreviewKind | null): preview is TextFilePreviewKind {
  return preview === "markdown" || preview === "json" || preview === "text";
}

async function detectPreview(
  source: string,
  filename: string,
  size: number,
): Promise<FilePreviewKind | null> {
  const candidate = previewKindForExtension(filename);
  if (!isTextPreview(candidate)) return candidate;
  if (size > MAX_PREVIEW_BYTES) return null;
  const bytes = await readFile(source);
  if (bytes.includes(0)) return null;
  try {
    utf8Decoder.decode(bytes);
    return candidate;
  } catch {
    return null;
  }
}

export class FileStore {
  private hosting: HostingStore;
  constructor(root?: string) {
    this.hosting = new HostingStore(root);
  }
  private directory(id: string) {
    return join(this.hosting.root, "files", id);
  }
  async metadata(id: string): Promise<HostedFileMetadata | null> {
    if (!FILE_ID.test(id)) return null;
    try {
      const directory = this.directory(id);
      const metadata = JSON.parse(
        await readFile(join(directory, "metadata.json"), "utf8"),
      ) as HostedFileMetadata;
      if (!metadata || typeof metadata !== "object") throw new Error("Invalid file metadata");
      const validPreview =
        metadata.preview === null ||
        (typeof metadata.preview === "string" && PREVIEW_KINDS.has(metadata.preview));
      const expectedDownloadUrl = `/files/${id}`;
      const expectedUrl = `/files/${id}/view`;
      if (
        metadata.id !== id ||
        typeof metadata.filename !== "string" ||
        !isSafeFilename(metadata.filename) ||
        typeof metadata.title !== "string" ||
        typeof metadata.size !== "number" ||
        !Number.isSafeInteger(metadata.size) ||
        metadata.size < 0 ||
        !validPreview ||
        !Number.isFinite(Date.parse(metadata.createdAt)) ||
        metadata.downloadUrl !== expectedDownloadUrl ||
        metadata.url !== expectedUrl
      )
        throw new Error("Invalid file metadata");
      return metadata;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      if (code && code !== "ENOTDIR") throw error;
      console.warn(`Skipping damaged file entry ${this.directory(id)}: ${String(error)}`);
      return null;
    }
  }
  async previewExists(id: string): Promise<boolean> {
    return (await this.getDownload(id)) !== null;
  }
  async getDownload(
    id: string,
  ): Promise<{ metadata: HostedFileMetadata; filePath: string; size: number } | null> {
    const metadata = await this.metadata(id);
    if (!metadata) return null;
    const filePath = join(this.directory(id), "content");
    try {
      const info = await lstat(filePath);
      return info.isFile() ? { metadata, filePath, size: info.size } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async getPreview(id: string): Promise<FilePreviewResponse | null> {
    const entry = await this.getDownload(id);
    if (!entry) return null;
    const { metadata, filePath } = entry;
    const { preview } = metadata;
    if (!isTextPreview(preview)) return { ...metadata, preview, content: null };
    try {
      return { ...metadata, preview, content: await readFile(filePath, "utf8") };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async list(): Promise<HostedFileMetadata[]> {
    let names: string[];
    try {
      names = await readdir(join(this.hosting.root, "files"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const entries = await Promise.all(
      names.filter((id) => FILE_ID.test(id)).map((id) => this.metadata(id)),
    );
    return entries.filter((entry) => entry !== null);
  }
  async publish(
    sourcePath: string,
    options: { filename?: string; title?: string } = {},
  ): Promise<HostedFileMetadata> {
    const resolvedInput = resolve(sourcePath);
    const source = await realpath(resolvedInput);
    const sourceInfo = await lstat(source);
    if (!sourceInfo.isFile())
      throw new ResourceValidationError("File source must be a regular file");
    await mkdir(this.hosting.root, { recursive: true });
    const root = await realpath(this.hosting.root);
    if (inside(source, root) || inside(root, source))
      throw new ResourceValidationError("Source must not overlap hosting storage");
    const filename = resolveFilename(resolvedInput, options.filename);
    const { size } = sourceInfo;
    const preview = await detectPreview(source, filename, size);
    return this.hosting.locked(async () => {
      const id = randomUUID();
      const metadata: HostedFileMetadata = {
        id,
        filename,
        title: options.title ?? filename,
        size,
        preview,
        createdAt: new Date().toISOString(),
        url: `/files/${id}/view`,
        downloadUrl: `/files/${id}`,
      };
      const temporary = this.directory(`.tmp-${id}`);
      await mkdir(temporary, { recursive: true });
      try {
        await copyFile(source, join(temporary, "content"), constants.COPYFILE_EXCL);
        await writeFile(join(temporary, "metadata.json"), JSON.stringify(metadata));
        await rename(temporary, this.directory(id));
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
      return metadata;
    });
  }
  async delete(id: string): Promise<void> {
    if (!FILE_ID.test(id)) throw new ResourceValidationError("Invalid file UUID");
    await this.hosting.locked(() => rm(this.directory(id), { recursive: true, force: true }));
  }
}
