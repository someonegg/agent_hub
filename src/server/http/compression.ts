import { createReadStream } from "node:fs";
import type { ServerResponse } from "node:http";
import { pipeline } from "node:stream";
import { brotliCompress, constants, createBrotliCompress, createGzip, gzip } from "node:zlib";

export const MIN_COMPRESS_BYTES = 1_024;

export type SupportedEncoding = "br" | "gzip";

const Q_VALUE_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

function brotliOptions(sizeHint: number) {
  return {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 4,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: sizeHint,
    },
  };
}

export function isCompressibleContentType(contentType: string): boolean {
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/javascript" ||
    mediaType === "application/xml" ||
    mediaType.endsWith("+json") ||
    mediaType.endsWith("+xml")
  );
}

export function negotiateEncoding(
  acceptEncoding: string | string[] | undefined,
): SupportedEncoding | null {
  const header = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding;
  if (!header) return null;

  const weights: Partial<Record<SupportedEncoding | "*", number>> = {};
  for (const part of header.split(",")) {
    const [token, ...parameters] = part.split(";");
    const coding = token?.trim().toLowerCase();
    if (coding !== "br" && coding !== "gzip" && coding !== "*") continue;

    let q = 1;
    let valid = true;
    for (const parameter of parameters) {
      const param = parameter.trim();
      if (!param) continue;
      const eq = param.indexOf("=");
      if (eq === -1) {
        valid = false;
        break;
      }
      const key = param.slice(0, eq).trim().toLowerCase();
      const value = param.slice(eq + 1).trim();
      if (key === "q") {
        if (!Q_VALUE_PATTERN.test(value)) {
          valid = false;
          break;
        }
        q = Number(value);
      }
    }
    if (valid) weights[coding] = Math.max(weights[coding] ?? 0, q);
  }

  const wildcardQ = weights["*"] ?? 0;
  const brQ = weights.br ?? wildcardQ;
  const gzipQ = weights.gzip ?? wildcardQ;
  if (brQ === 0 && gzipQ === 0) return null;
  return brQ >= gzipQ ? "br" : "gzip";
}

function appendVaryAcceptEncoding(response: ServerResponse): void {
  const existing = response.getHeader("Vary");
  if (existing === undefined) {
    response.setHeader("Vary", "Accept-Encoding");
    return;
  }
  const values = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  const tokens = values
    .flatMap((value) => value.split(","))
    .map((token) => token.trim().toLowerCase());
  if (tokens.includes("*") || tokens.includes("accept-encoding")) return;
  response.setHeader("Vary", [...values, "Accept-Encoding"].join(", "));
}

function isResponseClosed(response: ServerResponse): boolean {
  return response.destroyed || response.writableEnded || response.headersSent;
}

function canCompress(contentType: string, size: number): boolean {
  return size >= MIN_COMPRESS_BYTES && isCompressibleContentType(contentType);
}

function endNotModified(response: ServerResponse, contentType: string, size: number): boolean {
  if (response.statusCode !== 304) return false;
  if (canCompress(contentType, size)) appendVaryAcceptEncoding(response);
  response.end();
  return true;
}

function prepareCompression(
  response: ServerResponse,
  contentType: string,
  size: number,
): SupportedEncoding | null {
  response.removeHeader("Content-Encoding");
  response.setHeader("Content-Type", contentType);
  if (!canCompress(contentType, size)) return null;
  appendVaryAcceptEncoding(response);
  return negotiateEncoding(response.req?.headers["accept-encoding"]);
}

export function sendCompressedBuffer(
  response: ServerResponse,
  body: string | Buffer,
  contentType: string,
  headOnly = false,
): void {
  if (isResponseClosed(response)) return;

  const raw = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  if (endNotModified(response, contentType, raw.byteLength)) return;

  const encoding = prepareCompression(response, contentType, raw.byteLength);
  if (!encoding) {
    response.setHeader("Content-Length", raw.byteLength);
    response.end(headOnly ? undefined : raw);
    return;
  }

  if (headOnly) {
    // GET may fall back to the original body depending on the compressed size.
    response.removeHeader("Content-Length");
    response.end();
    return;
  }

  const finish = (error: Error | null, compressed: Buffer) => {
    if (isResponseClosed(response)) return;
    const useCompressed = !error && compressed.byteLength < raw.byteLength;
    if (useCompressed) response.setHeader("Content-Encoding", encoding);
    const payload = useCompressed ? compressed : raw;
    response.setHeader("Content-Length", payload.byteLength);
    response.end(payload);
  };

  if (encoding === "br") {
    brotliCompress(raw, brotliOptions(raw.byteLength), finish);
  } else {
    gzip(raw, finish);
  }
}

export function sendCompressedFile(
  response: ServerResponse,
  filePath: string,
  size: number,
  contentType: string,
  headOnly: boolean,
  onStreamError: (error: unknown) => void = () => {},
): void {
  if (isResponseClosed(response)) return;

  if (endNotModified(response, contentType, size)) return;

  const encoding = prepareCompression(response, contentType, size);

  if (encoding) {
    response.setHeader("Content-Encoding", encoding);
    response.removeHeader("Content-Length");
  } else {
    response.setHeader("Content-Length", size);
  }
  if (headOnly) {
    response.end();
    return;
  }

  const handleError = (error: NodeJS.ErrnoException | null) => {
    if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") onStreamError(error);
  };

  if (!encoding) {
    pipeline(createReadStream(filePath), response, handleError);
    return;
  }

  const compressor = encoding === "br" ? createBrotliCompress(brotliOptions(size)) : createGzip();
  pipeline(createReadStream(filePath), compressor, response, handleError);
}
