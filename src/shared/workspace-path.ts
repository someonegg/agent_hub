import { NODE_ID_PATTERN } from "./node-id.js";

export const WORKSPACE_HOME = "/app/";
export const ARTIFACTS_PATH = "/artifacts";

export const SESSION_ID_PATTERN = "[A-Za-z0-9_-]{20,100}";

const DIFF_PAGE_PATH = /^\/diffs\/([a-f0-9-]{36})$/;
const FILE_VIEW_PATH = /^\/files\/([a-f0-9-]{36})\/view$/;

export function parseDiffPagePath(pathname: string): string | null {
  return DIFF_PAGE_PATH.exec(pathname)?.[1] ?? null;
}

export function parseFileViewPath(pathname: string): string | null {
  return FILE_VIEW_PATH.exec(pathname)?.[1] ?? null;
}

export function isHostingPagePath(pathname: string): boolean {
  return (
    pathname === ARTIFACTS_PATH ||
    parseDiffPagePath(pathname) !== null ||
    parseFileViewPath(pathname) !== null
  );
}

const WORKSPACE_PATH = new RegExp(
  `^${WORKSPACE_HOME}(?:nodes/(${NODE_ID_PATTERN})/)?(?:sessions/(${SESSION_ID_PATTERN})/?)?$`,
);

export function parseWorkspacePath(pathname: string) {
  const match = WORKSPACE_PATH.exec(pathname);
  if (!match) return null;
  return { node: match[1], sessionId: match[2] ?? null };
}

const UPLOADS_PATH = new RegExp(
  `^/(?:nodes/(${NODE_ID_PATTERN})/)?uploads/(${SESSION_ID_PATTERN})/?$`,
);

export function parseUploadsPath(pathname: string) {
  const match = UPLOADS_PATH.exec(pathname);
  if (!match) return null;
  return { node: match[1], sessionId: match[2] };
}

const NODE_WORKSPACE_ALIAS = new RegExp(`^${WORKSPACE_HOME}nodes/(${NODE_ID_PATTERN})$`);

export function parseNodeWorkspaceAlias(pathname: string) {
  return NODE_WORKSPACE_ALIAS.exec(pathname)?.[1] ?? null;
}

export function isWorkspaceEntryAlias(pathname: string) {
  return pathname === "/" || pathname === "/index.html" || pathname === "/app";
}
