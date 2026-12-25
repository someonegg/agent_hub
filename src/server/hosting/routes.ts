import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pipeline } from "node:stream";

import { ARTIFACT_ID_SOURCE, parseFileViewPath } from "../../shared/workspace-path.js";
import { requestedByteRange, sendUnsatisfiableRange, setRangeHeaders } from "../http/byte-range.js";
import { sendCompressedFile } from "../http/compression.js";
import { matchesIfMatch, setETagAndCheckMatch } from "../http/file-etag.js";
import { mimeTypeForPath } from "../http/mime-types.js";
import { isSameOrigin } from "../http/origin.js";
import {
  decodePath,
  isMissingFile,
  reportRequestError,
  requestUrl,
} from "../http/request-errors.js";
import { type ApiRouter, type ApiRouterOptions, sendEmpty, sendJson } from "../http/router.js";
import { applyResponsePolicy, contentDisposition } from "../http/security.js";
import { DiffStore } from "./diff-store.js";
import { FileStore, inlinePreviewMimeType } from "./file-store.js";
import { HostingStore } from "./store.js";

const crossOriginError = {
  error: { code: "forbidden", message: "Cross-origin requests are not allowed" },
};

const ARTIFACT_DELETE_PATH = new RegExp(`^/api/v1/artifacts/(${ARTIFACT_ID_SOURCE})$`);
const WEB_ARTIFACT_PATH = new RegExp(
  `^/web/(${ARTIFACT_ID_SOURCE})/(?:(${ARTIFACT_ID_SOURCE})/(.*))?$`,
);

export function hostingRoutes(
  directory?: string,
  options: ApiRouterOptions = {},
  stores?: { diffs?: DiffStore; files?: FileStore },
): ApiRouter {
  const store = directory === undefined ? undefined : new HostingStore(directory);
  const diffs = stores?.diffs ?? (directory === undefined ? undefined : new DiffStore(directory));
  const files = stores?.files ?? (directory === undefined ? undefined : new FileStore(directory));
  return async (request, response) => {
    const url = requestUrl(request);
    const path = url.pathname;
    const head = request.method === "HEAD";
    if (path === "/api/v1/capabilities" && request.method === "GET") {
      sendJson(response, 200, { hosting: !!store });
      return true;
    }
    if (path.startsWith("/api/v1/diffs")) {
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
        sendEmpty(response, head ? 200 : 204);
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
      const match = /^\/api\/v1\/files\/([^/]+)$/.exec(path);
      const entry =
        files && match && request.method === "GET" ? await files.getPreview(match[1]) : null;
      if (entry) {
        sendJson(response, 200, entry);
      } else if (files && match && head && (await files.previewExists(match[1]))) {
        sendEmpty(response, 200);
      } else {
        sendJson(response, 404, { error: { code: "not_found", message: "File not found" } }, head);
      }
      return true;
    }
    if (path.startsWith("/files/")) {
      if (parseFileViewPath(path) !== null) return false;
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
      const etag = inlineMime ? `"hosted-${entry.metadata.id}"` : null;
      if (etag && !matchesIfMatch(response, etag)) {
        response.statusCode = 412;
        applyResponsePolicy(response, { kind: "api" });
        response.end();
        return true;
      }
      applyResponsePolicy(response, {
        kind: "binary",
        preview: Boolean(inlineMime),
        sandbox: inlineMime !== "application/pdf",
      });
      if (etag && setETagAndCheckMatch(response, etag)) {
        response.statusCode = 304;
        response.end();
        return true;
      }
      const range = requestedByteRange(request, etag, entry.size);
      if (range === "invalid") {
        sendUnsatisfiableRange(response, entry.size);
        return true;
      }
      if (inlineMime) response.setHeader("Accept-Ranges", "bytes");
      response.setHeader("Content-Type", inlineMime ?? "application/octet-stream");
      response.setHeader(
        "Content-Disposition",
        contentDisposition(inlineMime ? "inline" : "attachment", entry.metadata.filename),
      );
      setRangeHeaders(response, entry.size, range);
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
    const deletion = ARTIFACT_DELETE_PATH.exec(path);
    if (deletion && request.method === "DELETE") {
      if (!isSameOrigin(request)) {
        sendJson(response, 403, crossOriginError);
        return true;
      }
      if (await store.delete(deletion[1])) sendEmpty(response, 204);
      else missing();
      return true;
    }
    const match = WEB_ARTIFACT_PATH.exec(path);
    if (!match || (request.method !== "GET" && !head)) {
      missing();
      return true;
    }
    const entry = await store.get(match[1]);
    if (!entry) {
      missing();
      return true;
    }
    if (!match[2]) {
      response.statusCode = 302;
      applyResponsePolicy(response, { kind: "hosted-page" });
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
          applyResponsePolicy(response, { kind: "hosted-page" });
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
      applyResponsePolicy(response, { kind: "hosted-page" });
      sendCompressedFile(response, file, info.size, mimeTypeForPath(file), head, (error) =>
        reportRequestError(request, response, error, options),
      );
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      missing();
    }
    return true;
  };
}
