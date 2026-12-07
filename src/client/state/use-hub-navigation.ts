import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { SessionListResponse } from "../../shared/api-contract";

import {
  currentNode,
  currentWorkspace,
  navigateNode,
  sessionPath,
  workspaceHome,
} from "../node-path";
import { browserStorage } from "./browser-storage";
import { projectForSession } from "./catalog-groups";

const NAVIGATION_KEY = "ahub.navigation";
const SCROLL_SAVE_DELAY_MS = 250;
interface NavigationState {
  includeArchived: boolean;
  expanded: string[];
  scroll: number;
}
function readNavigation(): NavigationState {
  try {
    const value = JSON.parse(browserStorage.getItem(NAVIGATION_KEY) ?? "null");
    if (value && typeof value.includeArchived === "boolean" && Array.isArray(value.expanded))
      return value;
  } catch {
    /* Optional storage. */
  }
  return { includeArchived: false, expanded: [], scroll: 0 };
}
function saveNavigation(navigation: NavigationState, node: string | null) {
  try {
    browserStorage.setItem(NAVIGATION_KEY, JSON.stringify(navigation), node);
  } catch {
    /* Optional storage. */
  }
}
export function useSessionRoute() {
  const node = currentNode() ?? null;
  const [sessionId, setSessionId] = useState(() => currentWorkspace()?.sessionId ?? null);
  useEffect(() => {
    const pop = () => {
      const workspace = currentWorkspace();
      if ((workspace?.node ?? null) !== node) return;
      setSessionId(workspace?.sessionId ?? null);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [node]);
  return { sessionId, setSessionId };
}

export function useHubNavigation(
  list: SessionListResponse | null,
  sessionId: string | null,
  setSessionId: (id: string | null) => void,
) {
  const node = currentNode() ?? null;
  const [navigation, setNavigation] = useState(readNavigation);
  const navigationRef = useRef(navigation);
  const scrollSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  navigationRef.current = { ...navigation, scroll: navigationRef.current.scroll };
  const sidebar = useRef<HTMLElement>(null);
  const projectNav = useRef<HTMLElement>(null);
  const navigate = (id: string | null) => {
    const path = id === null ? workspaceHome() : sessionPath(id);
    if (window.location.pathname !== path) navigateNode(path);
    else window.scrollTo(0, 0);
    setSessionId(id);
    if (id === null && sessionId !== null) {
      const target = sidebar.current?.querySelector<HTMLAnchorElement>(
        `a[href="${sessionPath(sessionId)}"]`,
      );
      requestAnimationFrame(() => target?.focus({ preventScroll: true }));
    }
  };
  useEffect(() => {
    if (scrollSaveTimer.current !== null) {
      clearTimeout(scrollSaveTimer.current);
      scrollSaveTimer.current = null;
    }
    saveNavigation(navigationRef.current, node);
  }, [navigation, node]);
  useEffect(() => {
    const flushScroll = () => {
      if (scrollSaveTimer.current === null) return;
      clearTimeout(scrollSaveTimer.current);
      scrollSaveTimer.current = null;
      saveNavigation(navigationRef.current, node);
    };
    const onVisibilityChange = () => {
      if (document.hidden) flushScroll();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flushScroll();
    };
  }, [node]);
  const catalogLoaded = list !== null;
  useLayoutEffect(() => {
    if (projectNav.current?.getClientRects().length)
      projectNav.current.scrollTop = navigationRef.current.scroll;
  }, [catalogLoaded, sessionId]);
  useEffect(() => {
    if (sessionId === null) document.title = "Agent Hub";
  }, [sessionId]);
  const selectedProject = projectForSession(list, sessionId);
  let projectKey: string | undefined;
  if (selectedProject !== undefined) {
    projectKey =
      list?.projects.find((project) => project.directory === selectedProject)?.directory ??
      "unknown";
  }
  useEffect(() => {
    if (projectKey === undefined) return;
    setNavigation((current) =>
      current.expanded.includes(projectKey)
        ? current
        : { ...current, expanded: [...current.expanded, projectKey] },
    );
  }, [sessionId, projectKey]);
  const setIncludeArchived = (includeArchived: boolean) => {
    setNavigation((current) => ({ ...current, includeArchived }));
  };
  const toggleProject = (key: string) => {
    setNavigation((current) => ({
      ...current,
      expanded: current.expanded.includes(key)
        ? current.expanded.filter((id) => id !== key)
        : [...current.expanded, key],
    }));
  };
  const persistScroll = (element: HTMLElement) => {
    if (!element.getClientRects().length) return;
    navigationRef.current.scroll = element.scrollTop;
    if (scrollSaveTimer.current !== null) clearTimeout(scrollSaveTimer.current);
    scrollSaveTimer.current = setTimeout(() => {
      scrollSaveTimer.current = null;
      saveNavigation(navigationRef.current, node);
    }, SCROLL_SAVE_DELAY_MS);
  };
  return {
    sessionId,
    navigation,
    setIncludeArchived,
    toggleProject,
    persistScroll,
    sidebar,
    projectNav,
    navigate,
    selectedProject,
  };
}
