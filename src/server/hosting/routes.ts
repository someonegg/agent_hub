import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream";

import type { ApiRouterOptions } from "../http/api-router.js";
import { isSameOrigin } from "../http/origin.js";
import {
  decodePath,
  isMissingFile,
  reportRequestError,
  requestUrl,
} from "../http/request-errors.js";
import { type ApiRouter, sendJson } from "../http/router.js";
import { DiffStore } from "./diff-store.js";
import { FileStore, inlinePreviewMimeType } from "./file-store.js";
import { HostingStore } from "./store.js";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".xml": "application/xml",
  ".pdf": "application/pdf",
  ".webmanifest": "application/manifest+json",
  ".wav": "audio/wav",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
};
const crossOriginError = {
  error: { code: "forbidden", message: "Cross-origin requests are not allowed" },
};

function contentDisposition(disposition: "attachment" | "inline", filename: string): string {
  const ascii =
    filename
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || "download";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function parseByteRange(
  header: string,
  size: number,
): { start: number; end: number } | "invalid" | null {
  const match = /^bytes=\s*(\d*)-(\d*)\s*$/i.exec(header.trim());
  if (!match) return null;
  const [, firstByte, lastByte] = match;
  if (!firstByte && !lastByte) return null;
  if (size <= 0) return "invalid";
  if (!firstByte) {
    const suffix = Number(lastByte);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(firstByte);
  if (!Number.isSafeInteger(start) || start >= size) return "invalid";
  if (!lastByte) return { start, end: size - 1 };
  const end = Number(lastByte);
  if (!Number.isSafeInteger(end) || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

export function hostingRoutes(directory?: string, options: ApiRouterOptions = {}): ApiRouter {
  const store = directory === undefined ? undefined : new HostingStore(directory);
  const diffs = directory === undefined ? undefined : new DiffStore(directory);
  const files = directory === undefined ? undefined : new FileStore(directory);
  return async (request, response) => {
    const url = requestUrl(request);
    const path = url.pathname;
    const head = request.method === "HEAD";
    if (path === "/api/v1/capabilities" && request.method === "GET") {
      sendJson(response, 200, { hosting: !!store });
      return true;
    }
    if (path.startsWith("/api/v1/diffs")) {
      response.setHeader("Cache-Control", "private, no-store");
      const match = /^\/api\/v1\/diffs\/([^/]+)$/.exec(path);
      const entry = diffs && match && request.method === "GET" ? await diffs.get(match[1]) : null;
      if (diffs && match && request.method === "DELETE" && !isSameOrigin(request)) {
        sendJson(response, 403, crossOriginError);
      } else if (entry) {
        sendJson(response, 200, entry);
      } else if (
        diffs &&
        match &&
        (head || request.method === "DELETE") &&
        (await diffs.exists(match[1]))
      ) {
        if (!head) await diffs.delete(match[1]);
        response.statusCode = head ? 200 : 204;
        response.end();
      } else {
        sendJson(
          response,
          404,
          {
            error: { code: "not_found", message: "Diff not found or already cleaned up" },
          },
          head,
        );
      }
      return true;
    }
    if (path.startsWith("/api/v1/files")) {
      response.setHeader("Cache-Control", "private, no-store");
      const match = /^\/api\/v1\/files\/([^/]+)$/.exec(path);
      const entry =
        files && match && request.method === "GET" ? await files.getPreview(match[1]) : null;
      if (entry) {
        sendJson(response, 200, entry);
      } else if (files && match && head && (await files.previewExists(match[1]))) {
        response.statusCode = 200;
        response.end();
      } else {
        sendJson(response, 404, { error: { code: "not_found", message: "File not found" } }, head);
      }
      return true;
    }
    if (path.startsWith("/files/")) {
      if (/^\/files\/[a-f0-9-]{36}\/view$/.test(path)) return false;
      const missingFile = () =>
        sendJson(response, 404, { error: { code: "not_found", message: "File not found" } }, head);
      const match = /^\/files\/([^/]+)$/.exec(path);
      if (!files || !match || (request.method !== "GET" && !head)) {
        missingFile();
        return true;
      }
      const entry = await files.getDownload(match[1]);
      if (!entry) {
        missingFile();
        return true;
      }
      const inlineMime =
        url.searchParams.get("inline") === "1"
          ? inlinePreviewMimeType(entry.metadata.filename, entry.metadata.preview)
          : null;
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      response.setHeader("Cache-Control", "private, no-store");
      if (inlineMime) response.setHeader("Accept-Ranges", "bytes");
      const rangeHeader = request.headers.range;
      const range =
        inlineMime && !head && typeof rangeHeader === "string"
          ? parseByteRange(rangeHeader, entry.size)
          : null;
      if (range === "invalid") {
        response.statusCode = 416;
        response.setHeader("Content-Range", `bytes */${entry.size}`);
        response.setHeader("Content-Length", 0);
        response.end();
        return true;
      }
      response.setHeader("Content-Type", inlineMime ?? "application/octet-stream");
      response.setHeader(
        "Content-Disposition",
        contentDisposition(inlineMime ? "inline" : "attachment", entry.metadata.filename),
      );
      if (range) {
        response.statusCode = 206;
        response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${entry.size}`);
      }
      response.setHeader("Content-Length", range ? range.end - range.start + 1 : entry.size);
      if (head) response.end();
      else if (!response.destroyed)
        pipeline(createReadStream(entry.filePath, range ?? undefined), response, (error) => {
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE")
            reportRequestError(request, response, error, options);
        });
      return true;
    }
    if (!path.startsWith("/web/") && !path.startsWith("/api/v1/artifacts")) return false;
    const missing = () =>
      sendJson(
        response,
        404,
        { error: { code: "not_found", message: "Artifact not found" } },
        head,
      );
    if (!store) {
      missing();
      return true;
    }
    if (path === "/api/v1/artifacts" && request.method === "GET") {
      const groups = new Map<string, object[]>();
      for (const { artifact } of await store.entries()) {
        const list = groups.get(artifact.project) ?? [];
        list.push(artifact);
        groups.set(artifact.project, list);
      }
      sendJson(response, 200, {
        projects: [...groups].map(([directory, artifacts]) => ({ directory, artifacts })),
      });
      return true;
    }
    const deletion = /^\/api\/v1\/artifacts\/([a-f0-9]{32})$/.exec(path);
    if (deletion && request.method === "DELETE") {
      if (!isSameOrigin(request)) {
        sendJson(response, 403, crossOriginError);
        return true;
      }
      if (await store.delete(deletion[1])) {
        response.statusCode = 204;
        response.end();
      } else missing();
      return true;
    }
    const match = /^\/web\/([a-f0-9]{32})\/(?:([a-f0-9]{32})\/(.*))?$/.exec(path);
    if (!match || (request.method !== "GET" && !head)) {
      missing();
      return true;
    }
    response.removeHeader("Content-Security-Policy");
    response.setHeader("Cache-Control", "private, no-store");
    const entry = await store.get(match[1]);
    if (!entry) {
      missing();
      return true;
    }
    if (!match[2]) {
      response.statusCode = 302;
      response.setHeader(
        "Location",
        `/web/${entry.artifact.id}/${entry.artifact.snapshotId}/${url.search}`,
      );
      response.end();
      return true;
    }
    try {
      const relative = decodePath(match[3]);
      if (relative.split(/[\\/]/).some((part) => part === "..") || relative.includes("\0")) {
        missing();
        return true;
      }
      const snapshotRoot = resolve(entry.directory, "snapshots", match[2]);
      const root = await realpath(snapshotRoot);
      if (root !== snapshotRoot) {
        missing();
        return true;
      }
      let file = await realpath(resolve(root, relative || "index.html"));
      if (!file.startsWith(root + sep)) {
        missing();
        return true;
      }
      if ((await stat(file)).isDirectory()) {
        if (!path.endsWith("/")) {
          response.statusCode = 302;
          response.setHeader("Location", path + "/" + url.search);
          response.end();
          return true;
        }
        file = await realpath(join(file, "index.html"));
      }
      if (!file.startsWith(root + sep)) {
        missing();
        return true;
      }
      const info = await stat(file);
      if (!info.isFile()) {
        missing();
        return true;
      }
      response.setHeader(
        "Content-Type",
        types[extname(file).toLowerCase()] ?? "application/octet-stream",
      );
      response.setHeader("Content-Length", info.size);
      if (head) response.end();
      else if (!response.destroyed)
        pipeline(createReadStream(file), response, (error) => {
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE")
            reportRequestError(request, response, error, options);
        });
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      missing();
    }
    return true;
  };
}
