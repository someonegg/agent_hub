import { useCallback, useEffect, useRef, useState } from "react";

import type { SessionDetailResponse, SessionMessagesResponse } from "../../shared/api-contract";

import { api, ApiClientError } from "../api/client";
import { isAbort, messageFor } from "./request-errors";
import {
  INITIAL_RETRY_MS,
  isRetryableRequestError,
  nextRetryMs,
  waitForRetry,
} from "./retry-policy";
import type { SessionCache } from "./session-cache";

type FetchKind = "open" | "page" | "sync";
interface ActiveRequest {
  controller: AbortController;
  kind: FetchKind;
}
interface ReaderState {
  page: SessionMessagesResponse | null;
  tailing: boolean;
  pending: FetchKind | null;
  error: string | null;
  retrying: boolean;
  missing: boolean;
}
const initial: ReaderState = {
  page: null,
  tailing: false,
  pending: null,
  error: null,
  retrying: false,
  missing: false,
};

export function hasMoreMessages(page: SessionMessagesResponse | null): boolean {
  return page !== null && (page.items.at(-1)?.ordinal ?? 0) < page.total;
}

export function useSessionReader(
  sessionId: string,
  sessionDetail?: SessionDetailResponse | null,
  cache?: SessionCache,
  loadedOrdinalAtRequest = 0,
  onResetSessionWatch?: () => void,
) {
  const [state, setState] = useState<ReaderState>(() => {
    if (sessionDetail === null) return { ...initial, missing: true };
    const page = cache?.messages(sessionId) ?? null;
    return { ...initial, page, tailing: cache?.isTailing(page) ?? false };
  });
  const latestPage = useRef<SessionMessagesResponse | null>(state.page);
  const snapshot = useRef<SessionDetailResponse | null>(null);
  const tailing = useRef(state.tailing);
  const active = useRef<ActiveRequest | null>(null);
  const resumePage = useRef(false);
  const resetSessionWatchRef = useRef(onResetSessionWatch);
  resetSessionWatchRef.current = onResetSessionWatch;
  const [visible, setVisible] = useState(() => !document.hidden);

  const cancelRead = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
  }, []);

  const clearMessages = useCallback(() => {
    latestPage.current = null;
    snapshot.current = null;
    tailing.current = false;
    resumePage.current = false;
    cache?.storeMessages(sessionId, null);
    cache?.reportLoadedOrdinal(sessionId, 0);
    setState((s) => ({ ...s, page: null, tailing: false }));
  }, [cache, sessionId]);

  const fetchMessages = useCallback(
    async (kind: FetchKind, recovered = false) => {
      if (active.current) return false;
      if (document.hidden) {
        if (kind === "page") resumePage.current = true;
        return false;
      }
      if (kind === "page") resumePage.current = false;
      const controller = new AbortController();
      const request: ActiveRequest = { controller, kind };
      active.current = request;
      let page = kind === "open" ? null : latestPage.current;
      let retryMs = INITIAL_RETRY_MS;
      setState((s) => ({ ...s, pending: kind, error: null, retrying: false }));
      try {
        for (;;) {
          try {
            const after = page?.items.at(-1)?.ordinal ?? 0;
            const expectedTotal = snapshot.current?.total;
            const result = await api.messages(sessionId, { after, limit: 500 }, controller.signal);
            if (controller.signal.aborted || !result) return false;
            const targetTotal = expectedTotal ?? result.total;
            if (after < targetTotal && result.items.length === 0) {
              throw new ApiClientError(
                400,
                "ordinal_out_of_range",
                "Expected messages but received an empty range",
              );
            }
            const { items: receivedItems, ...rangeSnapshot } = result;
            snapshot.current ??= rangeSnapshot;
            const items =
              page && receivedItems.length
                ? [...page.items, ...receivedItems]
                : (page?.items ?? receivedItems);
            const loadedOrdinal = items.at(-1)?.ordinal ?? 0;
            const nextPage: SessionMessagesResponse = { ...snapshot.current, items };
            // Opening can reach the end of the range snapshot before catching up to the watch.
            const endOfHistory = page ? Math.max(expectedTotal ?? 0, result.total) : result.total;
            tailing.current ||= loadedOrdinal >= endOfHistory;
            latestPage.current = nextPage;
            cache?.storeMessages(sessionId, nextPage, tailing.current);
            cache?.reportLoadedOrdinal(sessionId, loadedOrdinal);
            setState({ ...initial, page: nextPage, tailing: tailing.current });
            return true;
          } catch (reason) {
            if (controller.signal.aborted || isAbort(reason)) return false;
            if (
              reason instanceof ApiClientError &&
              reason.code === "ordinal_out_of_range" &&
              !recovered
            ) {
              clearMessages();
              resetSessionWatchRef.current?.();
              page = null;
              recovered = true;
              continue;
            }
            if (!isRetryableRequestError(reason)) throw reason;
            setState((s) => ({ ...s, error: messageFor(reason), retrying: true }));
            await waitForRetry(retryMs, controller.signal);
            retryMs = nextRetryMs(retryMs);
          }
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          const missing = reason instanceof ApiClientError && reason.code === "session_not_found";
          if (missing) {
            clearMessages();
            cache?.storeReadingPosition(sessionId, null);
          }
          setState((s) => ({
            ...s,
            pending: null,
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
    [cache, clearMessages, sessionId],
  );

  useEffect(() => {
    resumePage.current = false;
    const page = cache?.messages(sessionId, true) ?? null;
    latestPage.current = page;
    if (page) {
      const { session, interaction, total, revision } = page;
      snapshot.current = { session, interaction, total, revision };
    } else {
      snapshot.current = null;
    }
    cache?.reportLoadedOrdinal(sessionId, page?.items.at(-1)?.ordinal ?? 0);
    tailing.current = cache?.isTailing(page) ?? false;
    setState({ ...initial, page, tailing: tailing.current });
    return () => {
      cancelRead();
      cache?.reportLoadedOrdinal(sessionId, null);
      resumePage.current = false;
    };
  }, [cache, cancelRead, sessionId]);

  useEffect(() => {
    if (sessionDetail === undefined) return;
    if (sessionDetail === null) {
      cancelRead();
      clearMessages();
      cache?.storeReadingPosition(sessionId, null);
      setState({ ...initial, missing: true });
      return;
    }
    const current = latestPage.current;
    if (current !== null && sessionDetail.total < loadedOrdinalAtRequest) {
      cancelRead();
      clearMessages();
      resetSessionWatchRef.current?.();
      setState(initial);
      void fetchMessages("open", true);
      return;
    }
    snapshot.current = sessionDetail;
    if (current === null) return;
    const nextPage: SessionMessagesResponse = { ...sessionDetail, items: current.items };
    latestPage.current = nextPage;
    cache?.storeMessages(sessionId, nextPage, tailing.current);
    setState((s) => (s.page === null ? s : { ...s, page: nextPage }));
  }, [
    cache,
    cancelRead,
    clearMessages,
    fetchMessages,
    loadedOrdinalAtRequest,
    sessionDetail,
    sessionId,
  ]);

  useEffect(() => {
    const visibility = () => {
      setVisible(!document.hidden);
      if (document.hidden) {
        if (active.current?.kind === "page") resumePage.current = true;
        cancelRead();
        setState((s) => ({
          ...s,
          pending: null,
          retrying: false,
          error: s.retrying ? null : s.error,
        }));
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [cancelRead]);

  const sessionMissing = sessionDetail === null;
  useEffect(() => {
    if (
      !visible ||
      sessionMissing ||
      state.pending !== null ||
      state.missing ||
      state.error !== null
    )
      return;
    if (state.page === null) {
      void fetchMessages("open");
      return;
    }
    if (!hasMoreMessages(state.page)) {
      resumePage.current = false;
      return;
    }
    if (state.tailing) void fetchMessages("sync");
    else if (resumePage.current) void fetchMessages("page");
  }, [fetchMessages, sessionMissing, state, visible]);

  const loadMore = useCallback(
    () =>
      !tailing.current && hasMoreMessages(latestPage.current)
        ? fetchMessages("page")
        : Promise.resolve(false),
    [fetchMessages],
  );
  const retryFromStart = useCallback(() => {
    cancelRead();
    clearMessages();
    return fetchMessages("open");
  }, [cancelRead, clearMessages, fetchMessages]);
  return {
    context: state.page,
    tailing: state.tailing,
    readerLoading: state.pending === "open" || state.pending === "page",
    readerBusy: state.pending !== null,
    readerError: state.error,
    readerRetrying: state.retrying,
    missing: state.missing,
    loadMore,
    retryFromStart,
  };
}
