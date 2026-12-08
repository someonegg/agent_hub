import type { Stats } from "node:fs";
import type { ServerResponse } from "node:http";

export function setFileETagAndCheckMatch(
  response: ServerResponse,
  info: Stats,
  prefix = "",
): boolean {
  const tag = `"${prefix}${info.size}-${info.mtimeMs}-${info.ctimeMs}"`;
  // The weak validator is shared by compressed and uncompressed representations.
  response.setHeader("ETag", `W/${tag}`);
  const condition = response.req.headers["if-none-match"];
  if (!condition) return false;
  return (
    condition.trim() === "*" ||
    condition.split(",").some((value) => value.trim().replace(/^W\//, "") === tag)
  );
}
