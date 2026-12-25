import type { Stats } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream";

import { requestedByteRange, sendUnsatisfiableRange, setRangeHeaders } from "./byte-range.js";
import { matchesIfMatch, setETagAndCheckMatch } from "./file-etag.js";
import { isMissingFile, reportRequestError } from "./request-errors.js";
import type { ApiRouterOptions } from "./router.js";
import { applyResponsePolicy, contentDisposition } from "./security.js";

export interface OpenedRegularFile {
  readonly handle: FileHandle;
  readonly info: Stats;
}

export interface BinaryFileResponseOptions {
  readonly file: OpenedRegularFile;
  readonly etag: string | null;
  readonly contentType: string;
  readonly preview: boolean;
  readonly acceptRanges: boolean;
  readonly disposition?: {
    readonly type: "inline" | "attachment";
    readonly filename: string;
  };
}

export async function openRegularFile(filePath: string): Promise<OpenedRegularFile | null> {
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

export async function sendBinaryFile(
  request: IncomingMessage,
  response: ServerResponse,
  params: BinaryFileResponseOptions,
  options: ApiRouterOptions = {},
): Promise<void> {
  const { handle, info } = params.file;
  const head = request.method === "HEAD";
  const etag = params.etag;

  try {
    if (etag && !matchesIfMatch(response, etag)) {
      await handle.close();
      response.statusCode = 412;
      applyResponsePolicy(response, { kind: "api" });
      response.end();
      return;
    }

    applyResponsePolicy(response, {
      kind: "binary",
      preview: params.preview,
      sandbox: params.contentType !== "application/pdf",
    });

    if (etag && setETagAndCheckMatch(response, etag)) {
      response.statusCode = 304;
      await handle.close();
      response.end();
      return;
    }

    const range = params.acceptRanges ? requestedByteRange(request, etag, info.size) : null;
    if (range === "invalid") {
      await handle.close();
      sendUnsatisfiableRange(response, info.size);
      return;
    }

    if (params.acceptRanges) response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Type", params.contentType);
    if (params.disposition) {
      response.setHeader(
        "Content-Disposition",
        contentDisposition(params.disposition.type, params.disposition.filename),
      );
    }
    setRangeHeaders(response, info.size, range);

    if (head || response.destroyed) {
      await handle.close();
      if (head) response.end();
      return;
    }

    pipeline(handle.createReadStream(range ?? undefined), response, (error) => {
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE")
        reportRequestError(request, response, error, options);
    });
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}
