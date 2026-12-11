import type { Stats } from "node:fs";
import type { ServerResponse } from "node:http";

export function weakFileETag(info: Stats, prefix = ""): string {
  // The weak validator is shared by compressed and uncompressed representations.
  return `W/"${prefix}${info.size}-${info.mtimeMs}-${info.ctimeMs}"`;
}

export function setFileETagAndCheckMatch(
  response: ServerResponse,
  info: Stats,
  prefix = "",
): boolean {
  return setETagAndCheckMatch(response, weakFileETag(info, prefix));
}

export function setETagAndCheckMatch(response: ServerResponse, etag: string): boolean {
  response.setHeader("ETag", etag);
  const tag = etag.replace(/^W\//, "");
  const condition = response.req.headers["if-none-match"];
  if (!condition) return false;
  return (
    condition.trim() === "*" ||
    condition.split(",").some((value) => value.trim().replace(/^W\//, "") === tag)
  );
}

export function matchesIfMatch(response: ServerResponse, etag: string): boolean {
  const condition = response.req.headers["if-match"];
  return (
    condition === undefined ||
    condition.trim() === "*" ||
    (!etag.startsWith("W/") && condition.split(",").some((value) => value.trim() === etag))
  );
}
