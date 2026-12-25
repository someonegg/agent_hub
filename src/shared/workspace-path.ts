import { NODE_ID_PATTERN } from "./node-id.js";

export const WORKSPACE_HOME = "/app/";
export const ARTIFACTS_PATH = "/artifacts";

export const SESSION_ID_PATTERN = "[A-Za-z0-9_-]{20,100}";
export const UUID_V4_SOURCE = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
export const UUID_V4_PATTERN = new RegExp(`^${UUID_V4_SOURCE}$`);
export const ARTIFACT_ID_SOURCE = "[a-f0-9]{32}";
export const ARTIFACT_ID_PATTERN = new RegExp(`^${ARTIFACT_ID_SOURCE}$`);

const DIFF_PAGE_PATH = new RegExp(`^/diffs/(${UUID_V4_SOURCE})$`);
const FILE_VIEW_PATH = new RegExp(`^/files/(${UUID_V4_SOURCE})/view$`);
const WEB_ARTIFACT_ROOT_PATH = new RegExp(`^/web/${ARTIFACT_ID_SOURCE}/$`);

export function isSafeHostedPath(pathname: string): boolean {
  return (
    WEB_ARTIFACT_ROOT_PATH.test(pathname) ||
    DIFF_PAGE_PATH.test(pathname) ||
    FILE_VIEW_PATH.test(pathname)
  );
}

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

const UPLOAD_VIEW_PATH = new RegExp(
  `^/(?:nodes/(${NODE_ID_PATTERN})/)?uploads/(${SESSION_ID_PATTERN})/(${UUID_V4_SOURCE})/view$`,
);

export function parseUploadViewPath(pathname: string) {
  const match = UPLOAD_VIEW_PATH.exec(pathname);
  if (!match) return null;
  return { node: match[1], sessionId: match[2], attachmentId: match[3] };
}

const NODE_WORKSPACE_ALIAS = new RegExp(`^${WORKSPACE_HOME}nodes/(${NODE_ID_PATTERN})$`);

export function parseNodeWorkspaceAlias(pathname: string) {
  return NODE_WORKSPACE_ALIAS.exec(pathname)?.[1] ?? null;
}

export function isWorkspaceEntryAlias(pathname: string) {
  return pathname === "/" || pathname === "/index.html" || pathname === "/app";
}
