import type { IncomingMessage, ServerResponse } from "node:http";

import { applyResponsePolicy } from "./security.js";

type ByteRange = { start: number; end: number };

export function requestedByteRange(
  request: IncomingMessage,
  etag: string | null,
  size: number,
): ByteRange | "invalid" | null {
  const { range: header, "if-range": ifRange } = request.headers;
  if (!etag || request.method !== "GET" || !header) return null;
  if (ifRange !== undefined && (typeof ifRange !== "string" || ifRange.trim() !== etag))
    return null;
  return parseByteRange(header, size);
}

function parseByteRange(header: string, size: number): ByteRange | "invalid" | null {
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

export function sendUnsatisfiableRange(response: ServerResponse, size: number) {
  response.statusCode = 416;
  applyResponsePolicy(response, { kind: "api" });
  response.removeHeader("ETag");
  response.setHeader("Content-Range", `bytes */${size}`);
  response.setHeader("Content-Length", 0);
  response.end();
}

export function setRangeHeaders(response: ServerResponse, size: number, range: ByteRange | null) {
  if (range) {
    response.statusCode = 206;
    response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  }
  response.setHeader("Content-Length", range ? range.end - range.start + 1 : size);
}
