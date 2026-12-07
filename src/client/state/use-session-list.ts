import { useCallback, useEffect, useRef, useState } from "react";

import type {
  SessionDetailResponse,
  SessionListQuery,
  SessionListResponse,
  UpdateRevision,
} from "../../shared/api-contract";

import { api } from "../api/client";
import { createRequestChannel } from "./request-channel";
import { messageFor } from "./request-errors";
import {
  INITIAL_RETRY_MS,
  isRetryableRequestError,
  nextRetryMs,
  waitForRetry,
} from "./retry-policy";
import type { SessionCache } from "./session-cache";

export interface WatchedSession {
  readonly sessionId: string;
  readonly detail: SessionDetailResponse | null;
  readonly loadedOrdinalAtRequest: number;
}

export function useSessionList(cache?: SessionCache, watchedSessionId: string | null = null) {
  const [list, setList] = useState<SessionListResponse | null>(() => cache?.list ?? null);
  const [watchedSession, setWatchedSession] = useState<WatchedSession | null>(null);
  const [listError, setError] = useState<string | null>(null);
  const [listRetrying, setRetrying] = useState(false);
  const listRevision = useRef(cache?.list?.revision);
  const sessionRevision = useRef<UpdateRevision | undefined>(undefined);
  const watchSuppressed = useRef(false);
  const previousWatchedSessionId = useRef<string | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const [connection, reconnect] = useState(0);
  const refresh = useCallback(() => {
    listRequest.current?.abort();
    listRevision.current = undefined;
    sessionRevision.current = undefined;
    if (cache) cache.list = null;
    reconnect((value) => value + 1);
  }, [cache]);

  const resetWatchedSession = useCallback(() => {
    listRequest.current?.abort();
    sessionRevision.current = undefined;
    watchSuppressed.current = false;
    setWatchedSession(null);
    reconnect((value) => value + 1);
  }, []);

  useEffect(() => {
    if (previousWatchedSessionId.current !== watchedSessionId) {
      previousWatchedSessionId.current = watchedSessionId;
      watchSuppressed.current = false;
      sessionRevision.current =
        watchedSessionId !== null ? cache?.messages(watchedSessionId)?.revision : undefined;
      setWatchedSession(null);
    }
    const channel = createRequestChannel();
    const start = () => {
      channel.cancel();
      if (document.visibilityState === "hidden") {
        setRetrying(false);
        return;
      }
      const request = channel.begin();
      const controller = request.controller;
      listRequest.current = controller;
      void (async () => {
        let retryMs = INITIAL_RETRY_MS;
        while (!controller.signal.aborted) {
          try {
            const sessionId = watchSuppressed.current ? null : watchedSessionId;
            const watch = sessionId === null ? {} : { sessionId };
            const query: SessionListQuery = listRevision.current
              ? {
                  ...watch,
                  wait: true,
                  revision: listRevision.current,
                  ...(sessionId !== null && sessionRevision.current
                    ? { sessionRevision: sessionRevision.current }
                    : {}),
                }
              : watch;
            const loadedOrdinalAtRequest =
              sessionId === null ? 0 : (cache?.loadedOrdinal(sessionId) ?? 0);
            const data = await api.sessions(query, controller.signal);
            if (!request.isCurrent()) return;
            if (data && "sessions" in data) {
              const { sessionDetail: _ignored, ...listOnly } = data;
              listRevision.current = listOnly.revision;
              if (cache) cache.list = listOnly;
              setList((previous) => {
                const times = new Map(
                  previous?.sessions.map((session) => [session.id, session.updatedAt]),
                );
                return {
                  ...listOnly,
                  sessions: listOnly.sessions.map((session) => ({
                    ...session,
                    updatedAt: newerTime(times.get(session.id) ?? null, session.updatedAt),
                  })),
                };
              });
            }
            const detail = data?.sessionDetail;
            if (detail !== undefined && watchedSessionId !== null) {
              if (detail === null) watchSuppressed.current = true;
              sessionRevision.current = detail?.revision;
              setWatchedSession({ sessionId: watchedSessionId, detail, loadedOrdinalAtRequest });
            }
            setError(null);
            setRetrying(false);
            retryMs = INITIAL_RETRY_MS;
          } catch (reason) {
            if (!request.isCurrent()) return;
            listRevision.current = undefined;
            sessionRevision.current = undefined;
            setError(messageFor(reason));
            const retryable = isRetryableRequestError(reason);
            setRetrying(retryable);
            if (!retryable) return;
            try {
              await waitForRetry(retryMs, controller.signal);
            } catch {
              return;
            }
            retryMs = nextRetryMs(retryMs);
          }
        }
      })();
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      channel.cancel();
      document.removeEventListener("visibilitychange", start);
    };
  }, [cache, connection, watchedSessionId]);

  const reportUpdatedAt = useCallback((id: string, updatedAt: string | null) => {
    setList((previous) => {
      if (previous === null) return previous;
      const index = previous.sessions.findIndex((session) => session.id === id);
      if (index === -1) return previous;
      const session = previous.sessions[index]!;
      const next = newerTime(session.updatedAt, updatedAt);
      if (next === session.updatedAt) return previous;
      const sessions = [...previous.sessions];
      sessions[index] = { ...session, updatedAt: next };
      return { ...previous, sessions };
    });
  }, []);
  return {
    list,
    watchedSession,
    reportUpdatedAt,
    listError,
    listRetrying,
    listLoading: list === null && listError === null,
    refresh,
    resetWatchedSession,
  };
}

function newerTime(previous: string | null, incoming: string | null): string | null {
  const next = incoming === null ? NaN : Date.parse(incoming);
  if (!Number.isFinite(next)) return previous;
  const current = previous === null ? NaN : Date.parse(previous);
  return !Number.isFinite(current) || next > current ? incoming : previous;
}
