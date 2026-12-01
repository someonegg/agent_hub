import { createHash } from "node:crypto";

import { SESSION_ID_PATTERN } from "../../shared/workspace-path.js";

export type OpaqueSessionId = string;

export function encodeStringTuple(...parts: readonly string[]): string {
  return parts.map((part) => `${part.length}:${part}`).join("");
}

export function opaqueIdForParts(...parts: readonly string[]): OpaqueSessionId {
  return createHash("sha256")
    .update(encodeStringTuple(...parts), "utf16le")
    .digest("base64url");
}

export function opaqueIdForPath(path: string): OpaqueSessionId {
  return createHash("sha256").update(path, "utf8").digest("base64url");
}

const OPAQUE_ID_PATTERN = new RegExp(`^${SESSION_ID_PATTERN}$`);

export { SESSION_ID_PATTERN };
export function isOpaqueId(value: string): boolean {
  return OPAQUE_ID_PATTERN.test(value);
}
