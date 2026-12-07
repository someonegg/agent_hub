import { useCallback, useEffect, useRef, useState } from "react";

import type { SessionMessagesResponse } from "../../shared/api-contract";

import { api, ApiClientError } from "../api/client";
import { isAbort, messageFor } from "./request-errors";
import {
  INITIAL_RETRY_MS,
  isRetryableRequestError,
  nextRetryMs,
  waitForRetry,
} from "./retry-policy";
import type { SessionCache } from "./session-cache";

type Operation = "open" | "resume" | "page" | "poll";
interface ActiveRequest {
  controller: AbortController;
  operation: Operation;
}
interface ReadState {
  page: SessionMessagesResponse | null;
  operation: Operation | null;
  error: string | null;
  retrying: boolean;
  missing: boolean;
}
const initial: ReadState = {
  page: null,
  operation: null,
  error: null,
  retrying: false,
  missing: false,
};

export function hasMoreMessages(page: SessionMessagesResponse | null): boolean {
  return page !== null && (page.items.at(-1)?.ordinal ?? 0) < page.total;
}

export function useSessionReader(sessionId: string, cache?: SessionCache) {
  const [state, setState] = useState(() => ({
    ...initial,
    page: cache?.messages(sessionId) ?? null,
  }));
  const latestPage = useRef(state.page);
  const active = useRef<ActiveRequest | null>(null);
  const suspended = useRef<Operation | null>(null);
  const [visible, setVisible] = useState(() => !document.hidden);

  const cancelRead = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
  }, []);

  const read = useCallback(
    async (operation: Operation) => {
      if (active.current) return false;
      if (document.hidden) {
        suspended.current = operation;
        return false;
      }
      suspended.current = null;
      const controller = new AbortController();
      const request = { controller, operation };
      active.current = request;
      let page = operation === "open" ? null : latestPage.current;
      let recovered = false;
      let retrying = false;
      let retryMs = INITIAL_RETRY_MS;
      setState((s) => ({ ...s, operation, error: null, retrying: false }));
      try {
        for (;;) {
          try {
            const baseQuery = { after: page?.items.at(-1)?.ordinal ?? 0, limit: 500 };
            const query =
              operation === "poll" && !recovered && !retrying && page !== null
                ? { ...baseQuery, wait: true as const, revision: page.revision }
                : baseQuery;
            const result = await api.messages(sessionId, query, controller.signal);
            if (controller.signal.aborted) return false;
            let nextPage: SessionMessagesResponse | null = null;
            if (result) {
              nextPage = page
                ? {
                    ...result,
                    items: result.items.length ? [...page.items, ...result.items] : page.items,
                  }
                : result;
              latestPage.current = nextPage;
              cache?.storeMessages(sessionId, nextPage);
            }
            setState((s) => ({
              ...s,
              page: nextPage ?? s.page,
              operation: null,
              error: null,
              retrying: false,
              missing: false,
            }));
            return true;
          } catch (reason) {
            if (controller.signal.aborted || isAbort(reason)) return false;
            if (
              reason instanceof ApiClientError &&
              reason.code === "ordinal_out_of_range" &&
              !recovered
            ) {
              cache?.storeMessages(sessionId, null);
              page = null;
              recovered = true;
              continue;
            }
            if (!isRetryableRequestError(reason)) throw reason;
            retrying = true;
            setState((s) => ({ ...s, error: messageFor(reason), retrying: true }));
            await waitForRetry(retryMs, controller.signal);
            retryMs = nextRetryMs(retryMs);
          }
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          const missing = reason instanceof ApiClientError && reason.code === "session_not_found";
          if (missing) {
            latestPage.current = null;
            cache?.storeMessages(sessionId, null);
            cache?.storeReadingPosition(sessionId, null);
          }
          setState((s) => ({
            page: missing ? null : s.page,
            operation: null,
            error: messageFor(reason),
            retrying: false,
            missing,
          }));
        }
        return false;
      } finally {
        if (active.current === request) active.current = null;
      }
    },
    [cache, sessionId],
  );

  useEffect(() => {
    suspended.current = null;
    const page = cache?.messages(sessionId, true) ?? null;
    latestPage.current = page;
    setState({ ...initial, page });
    void read(page ? "resume" : "open");
    return () => {
      cancelRead();
      suspended.current = null;
    };
  }, [cache, cancelRead, read, sessionId]);

  useEffect(() => {
    const visibility = () => {
      setVisible(!document.hidden);
      if (document.hidden) {
        if (active.current) suspended.current = active.current.operation;
        cancelRead();
        setState((s) => ({ ...s, operation: null, retrying: false }));
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [cancelRead]);

  useEffect(() => {
    if (!visible || state.operation) return;
    if (suspended.current) {
      void read(suspended.current);
      return;
    }
    if (state.error || hasMoreMessages(state.page) || state.page?.session.status === "archived")
      return;
    // The same request slot serializes history pagination and tail waiting.
    void read(state.page ? "poll" : "open");
  }, [read, visible, state]);

  const loadMore = useCallback(
    () => (hasMoreMessages(latestPage.current) ? read("page") : Promise.resolve(false)),
    [read],
  );
  const refreshLatest = useCallback(() => {
    cancelRead();
    return read(latestPage.current ? "resume" : "open");
  }, [cancelRead, read]);
  const retryFromStart = useCallback(() => {
    cancelRead();
    cache?.storeMessages(sessionId, null);
    return read("open");
  }, [cache, cancelRead, read, sessionId]);
  return {
    context: state.page,
    operation: state.operation,
    readerLoading:
      state.operation !== null && state.operation !== "poll" && state.operation !== "resume",
    readerError: state.error,
    readerRetrying: state.retrying,
    missing: state.missing,
    loadMore,
    refreshLatest,
    retryFromStart,
  };
}
