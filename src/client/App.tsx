import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import {
  ARTIFACTS_PATH,
  parseDiffPagePath,
  parseFileViewPath,
  parseUploadsPath,
  parseUploadViewPath,
} from "../shared/workspace-path";

import { ArtifactsPage } from "./components/ArtifactsPage";
import { CreateSession } from "./components/CreateSessionDialog";
import { DiffPage } from "./components/DiffPage";
import { FilePreviewPage } from "./components/FilePreviewPage";
import { HubSidebar } from "./components/HubSidebar";
import { NodeTabs } from "./components/NodeTabs";
import { SidebarToggle } from "./components/SidebarToggle";
import { UploadsPage } from "./components/UploadsPage";
import { t } from "./i18n";
import { currentNode, currentWorkspace, localPagePath, subscribeNode } from "./node-path";
import { SessionPage } from "./SessionPage";
import { browserStorage } from "./state/browser-storage";
import { SessionCache, SessionMessageCache } from "./state/session-cache";
import { SessionDraftProvider } from "./state/session-drafts";
import { useHubNavigation, useSessionRoute } from "./state/use-hub-navigation";
import { useSessionList } from "./state/use-session-list";
export function App({ multi = false }: { multi?: boolean } = {}) {
  const url = useSyncExternalStore(subscribeNode, () => location.href);
  const node = currentNode();
  const [headerControlsTarget, setHeaderControlsTarget] = useState<HTMLSpanElement | null>(null);
  const [messageCache] = useState(() => new SessionMessageCache());
  const caches = useRef(new Map<string | undefined, SessionCache>());
  const recentPaths = useRef(new Map<string, string>());
  useEffect(() => {
    if (!multi) return;
    const remember = () => {
      const active = currentWorkspace()?.node;
      if (active) {
        const { pathname, search, hash } = window.location;
        recentPaths.current.set(active, pathname + search + hash);
      }
    };
    remember();
    return subscribeNode(remember);
  }, [multi]);
  const uploadView = parseUploadViewPath(window.location.pathname);
  if (uploadView) {
    return (
      <FilePreviewPage
        key={`${uploadView.node ?? ""}:${uploadView.sessionId}:${uploadView.attachmentId}`}
        upload={{ sessionId: uploadView.sessionId, attachmentId: uploadView.attachmentId }}
      />
    );
  }
  const uploads = parseUploadsPath(window.location.pathname);
  if (uploads) {
    return (
      <UploadsPage
        key={`${uploads.node ?? ""}:${uploads.sessionId}`}
        sessionId={uploads.sessionId}
      />
    );
  }
  const path = localPagePath();
  if (parseDiffPagePath(path) !== null) return <DiffPage />;
  if (parseFileViewPath(path) !== null) return <FilePreviewPage />;
  if (path === ARTIFACTS_PATH) return <ArtifactsPage />;
  let cache = caches.current.get(node);
  if (!cache) {
    cache = new SessionCache(messageCache, node);
    caches.current.set(node, cache);
  }
  const brand = (
    <span className="hub-brand-icon" ref={setHeaderControlsTarget}>
      <img className="brand-logo" src="/favicon.svg" alt="" width="24" height="24" />
    </span>
  );
  return (
    <SessionDraftProvider>
      <div className="hub-with-header">
        {multi ? (
          <NodeTabs node={node} activeUrl={url} recentPaths={recentPaths.current} brand={brand} />
        ) : (
          <header className="hub-header">
            {brand}
            <span className="hub-brand-label">Agent Hub</span>
          </header>
        )}
        {!multi || node ? (
          <SessionHub key={node} cache={cache} headerControlsTarget={headerControlsTarget} />
        ) : null}
      </div>
    </SessionDraftProvider>
  );
}

function SessionHub({
  cache,
  headerControlsTarget,
}: {
  cache: SessionCache;
  headerControlsTarget: HTMLSpanElement | null;
}) {
  useTranslation();
  const sessionId = useSessionRoute();
  const catalog = useSessionList(cache, sessionId);
  const [agentFilter, setAgentFilter] = useState(() => browserStorage.getItem("ahub.agent") ?? "");
  const agents = catalog.list?.agents ?? [];
  const selectedAgent = agents.some((agent) => agent.nickname === agentFilter) ? agentFilter : "";
  useEffect(() => {
    if (!catalog.list) return;
    if (agentFilter !== selectedAgent) setAgentFilter("");
    browserStorage.setItem("ahub.agent", selectedAgent);
  }, [catalog.list, agentFilter, selectedAgent]);
  const visibleList = useMemo(
    () =>
      !selectedAgent || !catalog.list
        ? catalog.list
        : {
            ...catalog.list,
            sessions: catalog.list.sessions.filter((session) => session.agent === selectedAgent),
          },
    [catalog.list, selectedAgent],
  );
  const visibleCatalog = { ...catalog, list: visibleList };
  const hub = useHubNavigation(catalog.list, sessionId);
  const { navigate } = hub;
  const watchedSession =
    sessionId !== null && catalog.watchedSession?.sessionId === sessionId
      ? catalog.watchedSession
      : undefined;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => browserStorage.getItem("ahub.sidebar-collapsed") === "true",
  );
  const [createDirectory, setCreateDirectory] = useState<string | null>(null);
  function toggleSidebar() {
    const collapsed = !sidebarCollapsed;
    setSidebarCollapsed(collapsed);
    browserStorage.setItem("ahub.sidebar-collapsed", String(collapsed));
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLButtonElement>(
          collapsed ? ".hub-brand-icon .hub-sidebar-toggle" : ".hub-sidebar .hub-sidebar-toggle",
        )
        ?.focus({ preventScroll: true });
    });
  }
  return (
    <main
      className={`hub${sessionId ? " has-session" : ""}${sidebarCollapsed ? " sidebar-collapsed" : ""}`}
    >
      {headerControlsTarget
        ? createPortal(
            <>
              {sidebarCollapsed ? <SidebarToggle collapsed onToggle={toggleSidebar} /> : null}
              {sessionId ? (
                <button
                  className="hub-back"
                  type="button"
                  aria-label={t("backToList")}
                  onClick={() => navigate(null)}
                >
                  <svg
                    aria-hidden="true"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 12H3m7-7-7 7 7 7" />
                  </svg>
                </button>
              ) : null}
            </>,
            headerControlsTarget,
          )
        : null}
      <HubSidebar
        onCollapse={toggleSidebar}
        catalog={visibleCatalog}
        agentFilter={selectedAgent}
        onAgentFilter={setAgentFilter}
        hub={hub}
        onCreate={(directory) => setCreateDirectory(directory ?? "")}
      />
      <div className="hub-content">
        {sessionId ? (
          <SessionPage
            cache={cache}
            key={sessionId}
            sessionId={sessionId}
            sessionDetail={watchedSession?.detail}
            loadedOrdinalAtRequest={watchedSession?.loadedOrdinalAtRequest}
            onResetSessionWatch={catalog.resetWatchedSession}
            agents={agents}
            onNavigate={navigate}
            onCatalogChanged={catalog.refresh}
            onUpdatedAt={catalog.reportUpdatedAt}
          />
        ) : (
          <section className="hub-welcome">
            <p className="eyebrow">{t("projectHub")}</p>
            <h1>{t("selectASessionFromTheSidebar")}</h1>
            <p>{t("browseSessionsByProjectReadTheirHistoryAndContinueYourWork")}</p>
            <button type="button" onClick={() => setCreateDirectory("")}>
              {t("newSession")}
            </button>
          </section>
        )}
      </div>
      {createDirectory !== null ? (
        <CreateSession
          agents={agents}
          selectedAgent={selectedAgent}
          project={createDirectory}
          projects={(catalog.list?.projects ?? []).map((item) => ({ project: item.directory }))}
          onClose={() => setCreateDirectory(null)}
          onCreated={(operation) => {
            setCreateDirectory(null);
            catalog.refresh();
            if (operation.sessionId) navigate(operation.sessionId);
          }}
        />
      ) : null}
    </main>
  );
}
