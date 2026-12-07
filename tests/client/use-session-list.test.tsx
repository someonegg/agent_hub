// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionDetailResponse, UpdateRevision } from "../../src/shared/api-contract";

import { api, ApiClientError } from "../../src/client/api/client";
import { INITIAL_RETRY_MS } from "../../src/client/state/retry-policy";
import { SessionCache, SessionMessageCache } from "../../src/client/state/session-cache";
import { useSessionList } from "../../src/client/state/use-session-list";
import { firstPage, listBody, OTHER_SESSION_ID, SESSION_ID } from "./session.fixtures";

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 15; i++) await Promise.resolve();
  });
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function visibility(value: string) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  act(() => document.dispatchEvent(new Event("visibilitychange")));
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  visibility("visible");
});
describe("session catalog", () => {
  it("replaces structure atomically, continues after 204, and cancels on unmount", async () => {
    const next = deferred<typeof listBody | null>();
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce(listBody)
      .mockResolvedValueOnce(null)
      .mockReturnValueOnce(next.promise)
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    await flush();
    expect(sessions).toHaveBeenCalledTimes(3);
    expect(sessions.mock.calls[0]?.[0]).toEqual({});
    expect(sessions.mock.calls[2]?.[0]).toEqual({ wait: true, revision: listBody.revision });
    next.resolve({ ...listBody, revision: "b".repeat(43), sessions: [] });
    await flush();
    expect(view.result.current.list?.sessions).toEqual([]);
    const signal = sessions.mock.calls[3]?.[1];
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });
  it("pauses and aborts while hidden and resumes with the existing revision", async () => {
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce(listBody)
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    await flush();
    visibility("hidden");
    expect(sessions.mock.calls.at(-1)?.[1]?.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(sessions).toHaveBeenCalledTimes(2);
    visibility("visible");
    await flush();
    expect(sessions).toHaveBeenCalledTimes(3);
    expect(sessions.mock.calls.at(-1)?.[0]).toEqual({ wait: true, revision: listBody.revision });
    view.unmount();
  });
  it("preserves data, retries without a revision, and resumes long polling after recovery", async () => {
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce(listBody)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(listBody)
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    await flush();
    expect(view.result.current.list).toEqual(listBody);
    expect(view.result.current.listError).toBe("offline");
    expect(view.result.current.listRetrying).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(INITIAL_RETRY_MS));
    expect(sessions).toHaveBeenCalledTimes(4);
    expect(sessions.mock.calls[1]?.[0]).toEqual({ wait: true, revision: listBody.revision });
    expect(sessions.mock.calls[2]?.[0]).toEqual({});
    expect(sessions.mock.calls[3]?.[0]).toEqual({ wait: true, revision: listBody.revision });
    expect(view.result.current.listError).toBeNull();
    expect(view.result.current.listRetrying).toBe(false);
    view.unmount();
  });
  it("retries immediately without leaving the old backoff timer running", async () => {
    const sessions = vi
      .spyOn(api, "sessions")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(listBody)
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    await flush();
    expect(view.result.current.listRetrying).toBe(true);
    act(() => view.result.current.refresh());
    await flush();
    expect(view.result.current.listRetrying).toBe(false);
    expect(view.result.current.listError).toBeNull();
    expect(sessions).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(sessions).toHaveBeenCalledTimes(3);
    view.unmount();
  });
  it("retains terminal errors and manually refreshes without wait parameters", async () => {
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce(listBody)
      .mockRejectedValueOnce(new ApiClientError(400, "invalid_query", "stopped"))
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    await flush();
    expect(view.result.current.listError).toBe("stopped");
    expect(view.result.current.list).toEqual(listBody);
    expect(view.result.current.listRetrying).toBe(false);
    expect(sessions).toHaveBeenCalledTimes(2);
    act(() => view.result.current.refresh());
    await flush();
    expect(sessions.mock.calls.at(-1)?.[0]).toEqual({});
    view.unmount();
  });
  it("keeps newer local updatedAt values through list replacement without requests", async () => {
    const next = deferred<typeof listBody | null>();
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce(listBody)
      .mockReturnValueOnce(next.promise)
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    await flush();
    act(() => view.result.current.reportUpdatedAt(SESSION_ID, "2030-01-01T00:00:00Z"));
    const updated = view.result.current.list;
    expect(updated?.sessions[0]?.updatedAt).toBe("2030-01-01T00:00:00Z");
    expect(updated?.revision).toBe(listBody.revision);
    for (const value of [
      null,
      "invalid",
      listBody.sessions[0]!.updatedAt,
      "2030-01-01T00:00:00Z",
    ]) {
      act(() => view.result.current.reportUpdatedAt(SESSION_ID, value));
      expect(view.result.current.list).toBe(updated);
    }
    act(() => view.result.current.reportUpdatedAt("unknown", "2099-01-01T00:00:00Z"));
    expect(view.result.current.list).toBe(updated);
    expect(sessions).toHaveBeenCalledTimes(2);
    next.resolve({
      ...listBody,
      revision: "b".repeat(43),
      sessions: [
        { ...listBody.sessions[0]!, title: "Renamed", updatedAt: null },
        { ...listBody.sessions[0]!, id: "new", updatedAt: "2031-01-01T00:00:00Z" },
      ],
    });
    await flush();
    expect(
      view.result.current.list?.sessions.map(({ title, updatedAt }) => [title, updatedAt]),
    ).toEqual([
      ["Renamed", "2030-01-01T00:00:00Z"],
      [listBody.sessions[0]!.title, "2031-01-01T00:00:00Z"],
    ]);
    view.unmount();
  });
  it("ignores updatedAt feedback before loading and after deletion", async () => {
    const first = deferred<typeof listBody | null>();
    const next = deferred<typeof listBody | null>();
    vi.spyOn(api, "sessions")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise)
      .mockImplementation(() => new Promise(() => {}));
    const view = renderHook(useSessionList);
    act(() => view.result.current.reportUpdatedAt(SESSION_ID, "2099-01-01T00:00:00Z"));
    expect(view.result.current.list).toBeNull();
    first.resolve(listBody);
    await flush();
    expect(view.result.current.list).toEqual(listBody);
    next.resolve({ ...listBody, sessions: [] });
    await flush();
    const empty = view.result.current.list;
    act(() => view.result.current.reportUpdatedAt(SESSION_ID, "2099-01-01T00:00:00Z"));
    expect(view.result.current.list).toBe(empty);
    view.unmount();
  });

  it("watches the open session, reuses cached sessionRevision, handles detail-only updates, and resets on retry", async () => {
    const cache = new SessionCache(new SessionMessageCache(), undefined);
    cache.storeMessages(SESSION_ID, firstPage);
    const rev2 = "2".repeat(43) as UpdateRevision;
    const detail1: SessionDetailResponse = {
      session: firstPage.session,
      interaction: firstPage.interaction,
      revision: rev2,
      total: 2,
    };
    const otherDetail: SessionDetailResponse = {
      session: { ...firstPage.session, id: OTHER_SESSION_ID, title: "Other" },
      interaction: firstPage.interaction,
      revision: "3".repeat(43) as UpdateRevision,
      total: 1,
    };
    const watched = deferred<{ sessionDetail: SessionDetailResponse }>();
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce(listBody)
      .mockImplementationOnce(() => new Promise(() => {})) // idle wait on list
      .mockReturnValueOnce(watched.promise)
      .mockImplementationOnce(() => new Promise(() => {})) // next wait on SESSION_ID with rev2
      .mockResolvedValueOnce({ sessionDetail: otherDetail }) // switch to OTHER_SESSION_ID (no cached rev)
      .mockRejectedValueOnce(new Error("offline")) // retryable error resets both revisions
      .mockResolvedValueOnce({ ...listBody, sessionDetail: otherDetail }) // recovery plain read
      .mockImplementation(() => new Promise(() => {}));

    const view = renderHook(
      ({ sessionId }: { sessionId: string | null }) => useSessionList(cache, sessionId),
      { initialProps: { sessionId: null as string | null } },
    );
    await flush();
    expect(sessions.mock.calls[0]?.[0]).toEqual({});
    expect(sessions.mock.calls[1]?.[0]).toEqual({ wait: true, revision: listBody.revision });

    // Open cached session: aborts old wait, carries cached sessionRevision
    view.rerender({ sessionId: SESSION_ID });
    await flush();
    expect(sessions.mock.calls[1]?.[1]?.aborted).toBe(true);
    expect(sessions.mock.calls[2]?.[0]).toEqual({
      wait: true,
      revision: listBody.revision,
      sessionId: SESSION_ID,
      sessionRevision: firstPage.revision,
    });
    cache.reportLoadedOrdinal(SESSION_ID, 2);
    watched.resolve({ sessionDetail: detail1 });
    await flush();
    // Detail-only response does not overwrite list
    expect(view.result.current.list).toEqual(listBody);
    expect(view.result.current.watchedSession).toEqual({
      sessionId: SESSION_ID,
      detail: detail1,
      loadedOrdinalAtRequest: 1,
    });
    expect(sessions.mock.calls[3]?.[0]).toEqual({
      wait: true,
      revision: listBody.revision,
      sessionId: SESSION_ID,
      sessionRevision: rev2,
    });

    // Switch to uncached session: aborts old wait, clears watchedSession, omits sessionRevision
    view.rerender({ sessionId: OTHER_SESSION_ID });
    await flush();
    expect(sessions.mock.calls[3]?.[1]?.aborted).toBe(true);
    expect(sessions.mock.calls[4]?.[0]).toEqual({
      wait: true,
      revision: listBody.revision,
      sessionId: OTHER_SESSION_ID,
    });
    expect(view.result.current.watchedSession).toEqual({
      sessionId: OTHER_SESSION_ID,
      detail: otherDetail,
      loadedOrdinalAtRequest: 0,
    });
    // Error backoff resets both revisions, recovery sends plain read with sessionId
    expect(view.result.current.listRetrying).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(INITIAL_RETRY_MS));
    await flush();
    expect(sessions.mock.calls[6]?.[0]).toEqual({ sessionId: OTHER_SESSION_ID });
    expect(sessions.mock.calls[7]?.[0]).toEqual({
      wait: true,
      revision: listBody.revision,
      sessionId: OTHER_SESSION_ID,
      sessionRevision: otherDetail.revision,
    });
    // Cache list must not be polluted with sessionDetail
    expect(cache.list && "sessionDetail" in cache.list).toBe(false);

    // resetWatchedSession cancels the active wait, clears session state, and keeps list + revision
    act(() => view.result.current.resetWatchedSession());
    await flush();
    expect(sessions.mock.calls[7]?.[1]?.aborted).toBe(true);
    expect(view.result.current.list).toEqual(listBody);
    expect(view.result.current.watchedSession).toBeNull();
    expect(sessions.mock.calls[8]?.[0]).toEqual({
      wait: true,
      revision: listBody.revision,
      sessionId: OTHER_SESSION_ID,
    });
    view.unmount();
  });

  it("suppresses watching after sessionDetail: null across refresh/visibility/retry until leaving and reopening", async () => {
    const sessions = vi
      .spyOn(api, "sessions")
      .mockResolvedValueOnce({ ...listBody, sessionDetail: null })
      .mockImplementationOnce(() => new Promise(() => {})) // wait without sessionId
      .mockResolvedValueOnce(listBody) // refresh() still without sessionId
      .mockImplementationOnce(() => new Promise(() => {})) // wait after refresh
      .mockImplementationOnce(() => new Promise(() => {})) // visibility resume still without sessionId
      .mockImplementationOnce(() => new Promise(() => {})) // leave session (sessionId = null)
      .mockImplementation(() => new Promise(() => {})); // reopen session (re-watches)

    const view = renderHook(
      ({ sessionId }: { sessionId: string | null }) => useSessionList(undefined, sessionId),
      { initialProps: { sessionId: SESSION_ID as string | null } },
    );
    await flush();
    expect(view.result.current.watchedSession).toEqual({
      sessionId: SESSION_ID,
      detail: null,
      loadedOrdinalAtRequest: 0,
    });
    expect(sessions.mock.calls[1]?.[0]).toEqual({ wait: true, revision: listBody.revision });

    // refresh() keeps watch suppressed on same route
    act(() => view.result.current.refresh());
    await flush();
    expect(sessions.mock.calls[2]?.[0]).toEqual({});
    expect(sessions.mock.calls[3]?.[0]).toEqual({ wait: true, revision: listBody.revision });

    // visibility hide/show keeps watch suppressed
    visibility("hidden");
    visibility("visible");
    await flush();
    expect(sessions.mock.calls[4]?.[0]).toEqual({ wait: true, revision: listBody.revision });

    // Leave session clears watchedSession; reopening resumes watching
    view.rerender({ sessionId: null });
    await flush();
    expect(view.result.current.watchedSession).toBeNull();

    view.rerender({ sessionId: SESSION_ID });
    await flush();
    expect(sessions.mock.calls[6]?.[0]).toEqual({
      wait: true,
      revision: listBody.revision,
      sessionId: SESSION_ID,
    });
    view.unmount();
  });
});
