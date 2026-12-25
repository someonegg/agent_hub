import type { Stats } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { pipeline } from "node:stream";
import { buffer } from "node:stream/consumers";

import { isUploadAudio, MAX_UPLOAD_BYTES } from "../../shared/uploads.js";
import type { SessionReader } from "../application/session-reader.js";
import { inlinePreviewMimeType, previewKindCandidate } from "../file-preview.js";
import { normalizeRecording } from "../uploads/recording.js";
import { type UploadStore, validAttachmentId } from "../uploads/store.js";
import type { ApiRouteHandler } from "./api-route-handler.js";
import { requestedByteRange, sendUnsatisfiableRange, setRangeHeaders } from "./byte-range.js";
import { matchesIfMatch, setETagAndCheckMatch, weakFileETag } from "./file-etag.js";
import { isSameOrigin } from "./origin.js";
import { RequestBodyError } from "./request-body.js";
import { isMissingFile, reportRequestError, requestUrl } from "./request-errors.js";
import { type ApiRouter, type ApiRouterOptions, sendJson } from "./router.js";
import { applyResponsePolicy, contentDisposition } from "./security.js";
import { isOpaqueId } from "./session-path.js";

const SESSION_UPLOAD_API_PATH = /^\/api\/v1\/sessions\/([^/]+)\/uploads(?:\/([^/]+))?$/;
const UPLOAD_CONTENT_PATH = /^\/uploads\/([^/]+)\/([^/]+)(\/thumbnail)?$/;

async function* uploadChunks(request: IncomingMessage): AsyncIterable<Uint8Array> {
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > MAX_UPLOAD_BYTES) {
      request.resume();
      throw new RequestBodyError(413, "body_too_large", "Files must be at most 20 MiB");
    }
    yield buffer;
  }
  if (!request.complete || request.aborted) throw new Error("Upload interrupted");
}

function decodeSessionId(encoded: string): string | null {
  try {
    const id = decodeURIComponent(encoded);
    return isOpaqueId(id) ? id : null;
  } catch {
    return null;
  }
}

async function openAttachmentFile(
  filePath: string,
): Promise<{ handle: FileHandle; info: Stats } | null> {
  let handle: FileHandle;
  try {
    handle = await open(filePath, "r");
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      return null;
    }
    return { handle, info };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

export function createUploadRoutes(
  store: UploadStore,
  sessions: Pick<SessionReader, "getSession">,
): ApiRouteHandler {
  return {
    matches: (url) => SESSION_UPLOAD_API_PATH.test(url.pathname),
    async handle(request, response, url) {
      const match = SESSION_UPLOAD_API_PATH.exec(url.pathname);
      const id = match && decodeSessionId(match[1]);
      if (!match || !id) throw new RequestBodyError(400, "invalid_session", "Invalid sessionId");
      const attachmentId = match[2];
      if (attachmentId && !validAttachmentId(attachmentId))
        throw new RequestBodyError(400, "invalid_attachment", "Invalid attachment ID");
      const method = request.method;
      if ((method === "POST" || method === "DELETE") && !isSameOrigin(request))
        throw new RequestBodyError(403, "forbidden", "Cross-origin uploads are not allowed");
      const allowed = attachmentId ? ["GET", "DELETE"] : ["GET", "POST"];
      if (!method || !allowed.includes(method)) {
        response.setHeader("Allow", allowed.join(", "));
        sendJson(
          response,
          405,
          { error: { code: "method_not_allowed", message: "Method not allowed" } },
          method === "HEAD",
        );
        return true;
      }
      if (attachmentId) {
        if (method === "GET") {
          const preview = await store.getPreview(id, attachmentId);
          if (!preview) {
            sendJson(response, 404, {
              error: { code: "not_found", message: "Attachment not found" },
            });
            return true;
          }
          sendJson(response, 200, preview);
          return true;
        }
        await store.delete(id, attachmentId);
        sendJson(response, 200, { deleted: true });
        return true;
      }
      if (method === "POST" && Number(request.headers["content-length"]) > MAX_UPLOAD_BYTES) {
        request.resume();
        throw new RequestBodyError(413, "body_too_large", "Files must be at most 20 MiB");
      }
      if (!(await sessions.getSession(id)))
        throw new RequestBodyError(404, "not_found", "Session not found");
      if (method === "POST") {
        let filename = url.searchParams.get("filename") ?? "file";
        let type = request.headers["content-type"] ?? "application/octet-stream";
        let chunks: AsyncIterable<Uint8Array> | Uint8Array[] = uploadChunks(request);
        if (url.searchParams.get("source") === "recording" && isUploadAudio(type)) {
          const data = await buffer(chunks);
          const clip = await normalizeRecording(filename, data).catch(() => null);
          if (clip) {
            filename = clip.filename;
            type = clip.type;
          }
          chunks = [clip?.data ?? data];
        }
        const attachment = await store.upload(id, filename, type, chunks);
        sendJson(response, 201, attachment);
      } else {
        sendJson(response, 200, { items: await store.list(id) });
      }
      return true;
    },
    mapError: () => false,
  };
}

export function createUploadContentRoutes(
  store: UploadStore,
  options: ApiRouterOptions = {},
): ApiRouter {
  return async (request, response) => {
    const url = requestUrl(request);
    const match = UPLOAD_CONTENT_PATH.exec(url.pathname);
    if (!match) return false;
    const head = request.method === "HEAD";
    const fail = (status: number, code: string, message: string): true => {
      sendJson(response, status, { error: { code, message } }, head);
      return true;
    };
    if (request.method !== "GET" && !head) {
      response.setHeader("Allow", "GET, HEAD");
      return fail(405, "method_not_allowed", "Method not allowed");
    }
    const [, encodedSessionId, attachmentId, thumbnailPath] = match;
    const id = decodeSessionId(encodedSessionId);
    if (!id) return fail(400, "invalid_session", "Invalid sessionId");
    if (!validAttachmentId(attachmentId))
      return fail(400, "invalid_attachment", "Invalid attachment ID");
    const attachment = thumbnailPath ? null : await store.get(id, attachmentId);
    const path = thumbnailPath ? await store.thumbnail(id, attachmentId) : attachment?.path;
    const opened = path ? await openAttachmentFile(path) : null;
    if (!opened)
      return fail(
        404,
        "not_found",
        thumbnailPath ? "Thumbnail unavailable" : "Attachment not found",
      );

    const inlineMime =
      attachment !== null && url.searchParams.get("inline") === "1"
        ? inlinePreviewMimeType(
            attachment.filename,
            previewKindCandidate(attachment.filename, attachment.type),
            attachment.type,
          )
        : null;
    const previewType = thumbnailPath ? "image/webp" : inlineMime;
    const { handle, info } = opened;
    const etag = thumbnailPath
      ? weakFileETag(info, `${attachmentId}-thumbnail-`)
      : inlineMime
        ? `"upload-${attachmentId}-original"`
        : null;
    if (etag && !matchesIfMatch(response, etag)) {
      await handle.close();
      response.statusCode = 412;
      applyResponsePolicy(response, { kind: "api" });
      response.end();
      return true;
    }
    applyResponsePolicy(response, {
      kind: "binary",
      preview: previewType !== null,
      sandbox: previewType !== "application/pdf",
    });
    if (etag && setETagAndCheckMatch(response, etag)) {
      response.statusCode = 304;
      await handle.close();
      response.end();
      return true;
    }

    const range = requestedByteRange(request, inlineMime ? etag : null, info.size);
    if (range === "invalid") {
      await handle.close();
      sendUnsatisfiableRange(response, info.size);
      return true;
    }
    if (inlineMime) response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Type", previewType ?? "application/octet-stream");
    if (attachment)
      response.setHeader(
        "Content-Disposition",
        contentDisposition(inlineMime ? "inline" : "attachment", attachment.filename),
      );
    setRangeHeaders(response, info.size, range);
    if (head || response.destroyed) {
      await handle.close();
      if (head) response.end();
    } else {
      pipeline(handle.createReadStream(range ?? undefined), response, (error) => {
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE")
          reportRequestError(request, response, error, options);
      });
    }
    return true;
  };
}
