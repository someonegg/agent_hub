import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { ARTIFACTS_PATH, parseUploadsPath } from "../shared/workspace-path";

import { ArtifactsPage } from "./components/ArtifactsPage";
import { DiffPage } from "./components/DiffPage";
import { FilePreviewPage } from "./components/FilePreviewPage";
import { CreateSession } from "./components/HubManagement";
import { HubSidebar } from "./components/HubSidebar";
import { NodeTabs } from "./components/NodeTabs";
import { scrollToEdge } from "./components/scroll-position";
import { ScrollEdgeButton } from "./components/ScrollEdgeButton";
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
  if (path.startsWith("/diffs/")) return <DiffPage />;
  if (/^\/files\/[^/]+\/view$/.test(path)) return <FilePreviewPage />;
  if (path === ARTIFACTS_PATH) return <ArtifactsPage />;
  let cache = caches.current.get(node);
  if (!cache) {
    cache = new SessionCache(messageCache, node);
    caches.current.set(node, cache);
  }
  return (
    <SessionDraftProvider>
      <div className="hub-with-header">
        {multi ? (
          <NodeTabs node={node} activeUrl={url} recentPaths={recentPaths.current} />
        ) : (
          <header className="hub-header">
            <span className="hub-brand-icon">
              <img className="brand-logo" src="/favicon.svg" alt="" width="24" height="24" />
            </span>
            <span className="hub-brand-label">Agent Hub</span>
          </header>
        )}
        {!multi || node ? <SessionHub key={node} cache={cache} /> : null}
      </div>
    </SessionDraftProvider>
  );
}

function SessionHub({ cache }: { cache: SessionCache }) {
  useTranslation();
  const { sessionId, setSessionId } = useSessionRoute();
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
  const hub = useHubNavigation(catalog.list, sessionId, setSessionId);
  const { navigate, selectedProject } = hub;
  const watchedSession =
    sessionId !== null && catalog.watchedSession?.sessionId === sessionId
      ? catalog.watchedSession
      : undefined;
  const sessionAgent = catalog.list?.sessions.find((session) => session.id === sessionId)?.agent;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => browserStorage.getItem("ahub.sidebar-collapsed") === "true",
  );
  const [createDirectory, setCreateDirectory] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [topbarActionsTarget, setTopbarActionsTarget] = useState<HTMLDivElement | null>(null);
  const [topbarStatusTarget, setTopbarStatusTarget] = useState<HTMLDivElement | null>(null);
  const messageScroll = useRef<HTMLDivElement | null>(null);
  const handleMessageScrollChange = useCallback((element: HTMLDivElement | null) => {
    messageScroll.current = element;
  }, []);
  function toggleSidebar() {
    const collapsed = !sidebarCollapsed;
    setSidebarCollapsed(collapsed);
    browserStorage.setItem("ahub.sidebar-collapsed", String(collapsed));
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLButtonElement>(
          collapsed ? ".hub-topbar .hub-sidebar-toggle" : ".hub-sidebar .hub-sidebar-toggle",
        )
        ?.focus({ preventScroll: true });
    });
  }
  return (
    <main
      className={`hub${sessionId ? " has-session" : ""}${sidebarCollapsed ? " sidebar-collapsed" : ""}`}
    >
      <HubSidebar
        onCollapse={toggleSidebar}
        catalog={visibleCatalog}
        agentFilter={selectedAgent}
        onAgentFilter={setAgentFilter}
        hub={hub}
        onCreate={(directory) => {
          setCreateDirectory(directory);
          setCreateOpen(true);
        }}
      />
      <div className="hub-content">
        <div className="hub-topbar">
          <div className="hub-topbar-inner">
            {sidebarCollapsed ? <SidebarToggle collapsed onToggle={toggleSidebar} /> : null}
            {sessionId ? (
              <>
                <button
                  className="hub-back"
                  type="button"
                  aria-label={t("backToList")}
                  onClick={() => navigate(null)}
                >
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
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
                <strong>
                  {catalog.list?.projects
                    .find((project) => project.directory === selectedProject)
                    ?.directory.split(/[\\/]/)
                    .filter(Boolean)
                    .at(-1) ?? t("unknownProject")}
                </strong>
                {sessionAgent ? (
                  <>
                    <span aria-hidden="true">/</span>
                    <span>{sessionAgent}</span>
                  </>
                ) : null}
                <ScrollEdgeButton
                  edge="top"
                  onClick={() => scrollToEdge(messageScroll.current, "top")}
                />
                <div className="hub-topbar-actions" ref={setTopbarActionsTarget} />
              </>
            ) : null}
          </div>
        </div>
        {sessionId ? <div className="hub-topbar-status" ref={setTopbarStatusTarget} /> : null}
        {sessionId ? (
          <SessionPage
            cache={cache}
            key={sessionId}
            sessionId={sessionId}
            sessionDetail={watchedSession?.detail}
            loadedOrdinalAtRequest={watchedSession?.loadedOrdinalAtRequest}
            onResetSessionWatch={catalog.resetWatchedSession}
            agents={agents}
            topbarActionsTarget={topbarActionsTarget}
            topbarStatusTarget={topbarStatusTarget}
            onNavigate={navigate}
            onMessageScrollChange={handleMessageScrollChange}
            onCatalogChanged={catalog.refresh}
            onUpdatedAt={catalog.reportUpdatedAt}
          />
        ) : (
          <section className="hub-welcome">
            <p className="eyebrow">{t("projectHub")}</p>
            <h1>{t("selectASessionFromTheSidebar")}</h1>
            <p>{t("browseSessionsByProjectReadTheirHistoryAndContinueYourWork")}</p>
            <button
              type="button"
              onClick={() => {
                setCreateDirectory(null);
                setCreateOpen(true);
              }}
            >
              {t("newSession")}
            </button>
          </section>
        )}
      </div>
      {createOpen ? (
        <CreateSession
          agents={agents}
          selectedAgent={selectedAgent}
          project={createDirectory ?? ""}
          projects={(catalog.list?.projects ?? []).map((item) => ({ project: item.directory }))}
          onClose={() => setCreateOpen(false)}
          onCreated={(operation) => {
            setCreateOpen(false);
            catalog.refresh();
            if (operation.sessionId) navigate(operation.sessionId);
          }}
        />
      ) : null}
    </main>
  );
}
