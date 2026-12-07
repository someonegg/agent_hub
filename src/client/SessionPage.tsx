import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SessionAgent, SessionDetailResponse } from "../shared/api-contract";

import { ErrorState } from "./components/ErrorState";
import { ManageSession, OperationStatus, ResumeSession } from "./components/HubManagement";
import { InternalLink } from "./components/InternalLink";
import { SessionReader } from "./components/SessionReader";
import { t } from "./i18n";
import { workspaceHome } from "./node-path";
import type { ReadingPosition, SessionCache } from "./state/session-cache";
import { useHubOperation } from "./state/use-hub-operation";
import { useSessionReader } from "./state/use-session-reader";

interface SessionPageProps {
  cache?: SessionCache;
  agents?: readonly SessionAgent[];
  sessionId: string;
  sessionDetail?: SessionDetailResponse | null;
  loadedOrdinalAtRequest?: number;
  onResetSessionWatch?: () => void;
  topbarActionsTarget?: HTMLElement | null;
  topbarStatusTarget?: HTMLElement | null;
  onNavigate?: (id: string | null) => void;
  onMessageScrollChange?: (element: HTMLDivElement | null) => void;
  onCatalogChanged?: () => void;
  onUpdatedAt?: (id: string, updatedAt: string | null) => void;
}

export function SessionPage({
  sessionId,
  sessionDetail,
  loadedOrdinalAtRequest,
  onResetSessionWatch,
  cache,
  agents = [],
  topbarActionsTarget = null,
  topbarStatusTarget = null,
  onNavigate,
  onMessageScrollChange,
  onCatalogChanged,
  onUpdatedAt,
}: SessionPageProps) {
  useTranslation();
  const focused = useRef(false);
  const reader = useSessionReader(
    sessionId,
    sessionDetail,
    cache,
    loadedOrdinalAtRequest,
    onResetSessionWatch,
  );
  const [managementOperation, setManagementOperation] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const deleted = useRef(false);
  const missing = useRef(reader.missing);
  missing.current = reader.missing;
  useEffect(() => {
    deleted.current = false;
    setHandoffBusy(false);
  }, [sessionId]);
  const operation = useHubOperation(sessionId, (op) => {
    onCatalogChanged?.();
    if (op.type === "delete") {
      deleted.current = true;
      cache?.storeMessages(sessionId, null);
      cache?.storeReadingPosition(sessionId, null);
      onNavigate?.(null);
    }
  });
  const handleReadingPositionChange = useCallback(
    (position: ReadingPosition) => {
      if (deleted.current || missing.current) return;
      cache?.storeReadingPosition(sessionId, position);
    },
    [cache, sessionId],
  );
  const showManagementStatus = operation.operation
    ? operation.operation.type === "archive" || operation.operation.type === "delete"
    : managementOperation;
  const sessionTitle = reader.context === null ? null : reader.context.session.title;

  const displayedId = reader.context?.session.id;
  const updatedAt = reader.context?.session.updatedAt;
  useEffect(() => {
    if (displayedId !== undefined && updatedAt !== undefined) onUpdatedAt?.(displayedId, updatedAt);
  }, [displayedId, updatedAt, onUpdatedAt]);

  useEffect(() => {
    document.title = sessionTitle === null ? "Agent Hub" : `${sessionTitle} · Agent Hub`;
  }, [sessionTitle]);

  useEffect(() => {
    if (sessionTitle !== null && !focused.current) {
      focused.current = true;
      document.getElementById("session-title")?.focus({ preventScroll: true });
    }
  }, [sessionTitle]);

  return (
    <div className="reader-page">
      {reader.context ? (
        <SessionReader
          managementBusy={operation.busy || handoffBusy}
          operationStatus={
            !showManagementStatus ? <OperationStatus controller={operation} compact /> : null
          }
          recoveryActions={
            !(
              reader.context.interaction?.supported &&
              reader.context.interaction.state === "connected"
            ) ? (
              <ResumeSession
                key={sessionId}
                session={reader.context.session}
                controller={operation}
                onStart={() => setManagementOperation(false)}
              />
            ) : null
          }
          management={
            <ManageSession
              management={
                agents.find((agent) => agent.nickname === reader.context!.session.origin.agent)
                  ?.management
              }
              key={sessionId}
              triggerTarget={topbarActionsTarget}
              statusTarget={topbarStatusTarget}
              interaction={reader.context.interaction}
              controller={operation}
              showStatus={showManagementStatus}
              onStart={() => setManagementOperation(true)}
              onHandoffBusyChange={setHandoffBusy}
              session={reader.context.session}
            />
          }
          context={reader.context}
          onNavigate={onNavigate}
          onMessageScrollChange={onMessageScrollChange}
          readingPosition={cache?.readingPosition(sessionId) ?? null}
          onReadingPositionChange={handleReadingPositionChange}
          tailing={reader.tailing}
          readerLoading={reader.readerLoading}
          readerBusy={reader.readerBusy}
          onLoadMore={reader.loadMore}
          error={reader.readerError}
          retrying={reader.readerRetrying}
        />
      ) : reader.missing || reader.readerError ? (
        <section className="reader">
          <ErrorState
            title={reader.missing ? t("sessionNotFound") : t("couldNotLoadSession")}
            message={reader.readerError}
            onRetry={reader.missing ? undefined : () => void reader.retryFromStart()}
            retryLabel={t("retryOpeningSession")}
          />
          {reader.missing ? (
            <InternalLink
              href={workspaceHome()}
              onNavigate={onNavigate ? () => onNavigate(null) : undefined}
            >
              {t("backToHome")}
            </InternalLink>
          ) : null}
        </section>
      ) : (
        <section className="reader reader-welcome">
          <p className="loading" role="status">
            {t("openingSession")}
          </p>
        </section>
      )}
    </div>
  );
}
