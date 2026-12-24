import { NODE_ID_PATTERN } from "../shared/node-id";
import { parseWorkspacePath, WORKSPACE_HOME } from "../shared/workspace-path";

const NODE_PATH = new RegExp(`^/nodes/(${NODE_ID_PATTERN})(?=/|$)`);

export function currentNode() {
  return currentWorkspace()?.node ?? NODE_PATH.exec(window.location.pathname)?.[1];
}

export function currentWorkspace() {
  return parseWorkspacePath(window.location.pathname);
}

export function workspaceHome(node = currentNode()) {
  return node ? `${WORKSPACE_HOME}nodes/${node}/` : WORKSPACE_HOME;
}

export function sessionPath(sessionId: string) {
  return `${workspaceHome()}sessions/${encodeURIComponent(sessionId)}`;
}

export function nodePagePath(path: string, node = currentNode()) {
  return node ? `/nodes/${node}${path}` : path;
}

export function localPagePath() {
  return window.location.pathname.replace(NODE_PATH, "") || "/";
}

export function nodeApiPath(path: string, node = currentNode()) {
  return node ? path.replace(/^\/api\/v1(?=\/|$)/, `/api/nodes/${node}/v1`) : path;
}

export function nodeStorageKey(key: string, node = currentNode() ?? null) {
  return node ? `${key}.node.${node}` : key;
}

export function subscribeNode(listener: () => void) {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
}

let pendingListPath: string | undefined;

export function watchSessionHistory() {
  const media = window.matchMedia?.("(width < 768px)");
  let sessionHome: string | undefined;

  function syncSession() {
    if (media?.matches && !history.state?.ahubSession && currentWorkspace()?.sessionId) {
      const url = location.href;
      history.replaceState(null, "", workspaceHome());
      history.pushState({ ahubSession: true }, "", url);
    }
    sessionHome = history.state?.ahubSession ? workspaceHome() : undefined;
  }

  // The list underneath may belong to a different node after switching tabs.
  function onPop() {
    if (sessionHome && currentWorkspace()?.sessionId === null) {
      history.replaceState(null, "", pendingListPath ?? sessionHome);
      window.scrollTo(0, 0);
    }
    pendingListPath = undefined;
    syncSession();
  }
  syncSession();
  media?.addEventListener?.("change", syncSession);
  // Restore the list URL before route subscribers read it.
  window.addEventListener("popstate", onPop, true);
  return () => {
    pendingListPath = undefined;
    media?.removeEventListener?.("change", syncSession);
    window.removeEventListener("popstate", onPop, true);
  };
}

export function navigateNode(path: string) {
  const state = history.state;
  const destination = state?.ahubSession
    ? parseWorkspacePath(new URL(path, location.href).pathname)
    : null;
  if (destination?.sessionId === null) {
    const needsBack = !pendingListPath;
    pendingListPath = path;
    if (needsBack) history.back();
    return;
  }
  history.replaceState(destination ? state : null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}
