import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve, sep } from "node:path";

import { ARTIFACT_ID_SOURCE, parseFileViewPath } from "../../shared/workspace-path.js";
import { inlinePreviewMimeType } from "../file-preview.js";
import { DiffStore } from "../hosting/diff-store.js";
import { FileStore } from "../hosting/file-store.js";
import { HostingStore } from "../hosting/store.js";
import { openRegularFile, sendBinaryFile } from "./binary-response.js";
import { sendCompressedFile } from "./compression.js";
import { mimeTypeForPath } from "./mime-types.js";
import { isSameOrigin } from "./origin.js";
import {
  decodePath,
  HttpRouteError,
  isMissingFile,
  reportRequestError,
  requestUrl,
} from "./request-errors.js";
import { type ApiRouter, type ApiRouterOptions, sendEmpty, sendJson } from "./router.js";
import { applyResponsePolicy } from "./security.js";

const ARTIFACT_DELETE_PATH = new RegExp(`^/api/v1/artifacts/(${ARTIFACT_ID_SOURCE})$`);
const WEB_ARTIFACT_PATH = new RegExp(
  `^/web/(${ARTIFACT_ID_SOURCE})/(?:(${ARTIFACT_ID_SOURCE})/(.*))?$`,
);

export interface HostingStores {
  readonly artifacts: HostingStore;
  readonly diffs: DiffStore;
  readonly files: FileStore;
}

export function createHostingStores(directory: string): HostingStores {
  return {
    artifacts: new HostingStore(directory),
    diffs: new DiffStore(directory),
    files: new FileStore(directory),
  };
}

async function handleHostingApi(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  stores?: HostingStores,
): Promise<boolean> {
  const path = url.pathname;
  const head = request.method === "HEAD";
  if (path === "/api/v1/capabilities") {
    if (request.method !== "GET" && !head) return false;
    sendJson(response, 200, { hosting: Boolean(stores) }, head);
    return true;
  }
  if (path.startsWith("/api/v1/diffs")) {
    const diffs = stores?.diffs;
    const match = /^\/api\/v1\/diffs\/([^/]+)$/.exec(path);
    const entry = diffs && match && request.method === "GET" ? await diffs.get(match[1]) : null;
    if (diffs && match && request.method === "DELETE" && !isSameOrigin(request)) {
      throw new HttpRouteError(403, "forbidden", "Cross-origin requests are not allowed");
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
    const files = stores?.files;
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
  if (!path.startsWith("/api/v1/artifacts")) return false;
  const missing = () =>
    sendJson(response, 404, { error: { code: "not_found", message: "Artifact not found" } }, head);
  const store = stores?.artifacts;
  if (!store) {
    missing();
    return true;
  }
  if (path === "/api/v1/artifacts" && (request.method === "GET" || head)) {
    const groups = new Map<string, object[]>();
    for (const { artifact } of await store.entries()) {
      const list = groups.get(artifact.project) ?? [];
      list.push(artifact);
      groups.set(artifact.project, list);
    }
    sendJson(
      response,
      200,
      {
        projects: [...groups].map(([directory, artifacts]) => ({ directory, artifacts })),
      },
      head,
    );
    return true;
  }
  const deletion = ARTIFACT_DELETE_PATH.exec(path);
  if (deletion && request.method === "DELETE") {
    if (!isSameOrigin(request)) {
      throw new HttpRouteError(403, "forbidden", "Cross-origin requests are not allowed");
    }
    if (await store.delete(deletion[1])) sendEmpty(response, 204);
    else missing();
    return true;
  }
  missing();
  return true;
}

export function createHostingApiRoutes(stores?: HostingStores): ApiRouter {
  return async (request, response) =>
    handleHostingApi(request, response, requestUrl(request), stores);
}

export function createHostingContentRoutes(
  stores?: HostingStores,
  options: ApiRouterOptions = {},
): ApiRouter {
  return async (request, response) =>
    handleHostingContent(request, response, requestUrl(request), stores, options);
}

async function handleHostingContent(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  stores?: HostingStores,
  options: ApiRouterOptions = {},
): Promise<boolean> {
  const path = url.pathname;
  const head = request.method === "HEAD";

  if (path.startsWith("/files/")) {
    if (parseFileViewPath(path) !== null) return false;
    const missingFile = () =>
      sendJson(response, 404, { error: { code: "not_found", message: "File not found" } }, head);
    const files = stores?.files;
    const match = /^\/files\/([^/]+)$/.exec(path);
    if (!files || !match || (request.method !== "GET" && !head)) {
      missingFile();
      return true;
    }
    const entry = await files.getDownload(match[1]);
    const opened = entry ? await openRegularFile(entry.filePath) : null;
    if (!entry || !opened) {
      missingFile();
      return true;
    }
    const inlineMime =
      url.searchParams.get("inline") === "1"
        ? inlinePreviewMimeType(entry.metadata.filename, entry.metadata.preview)
        : null;
    const etag = inlineMime ? `"hosted-${entry.metadata.id}"` : null;
    await sendBinaryFile(
      request,
      response,
      {
        file: opened,
        etag,
        contentType: inlineMime ?? "application/octet-stream",
        preview: Boolean(inlineMime),
        acceptRanges: Boolean(inlineMime),
        disposition: {
          type: inlineMime ? "inline" : "attachment",
          filename: entry.metadata.filename,
        },
      },
      options,
    );
    return true;
  }

  if (!path.startsWith("/web/")) return false;
  const missing = () =>
    sendJson(response, 404, { error: { code: "not_found", message: "Artifact not found" } }, head);
  const store = stores?.artifacts;
  const match = store ? WEB_ARTIFACT_PATH.exec(path) : null;
  if (!store || !match || (request.method !== "GET" && !head)) {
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
}
