// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { api, ApiClientError } from "../../src/client/api/client";
import { SessionCache, SessionMessageCache } from "../../src/client/state/session-cache";
import { useSessionReader } from "../../src/client/state/use-session-reader";
import { firstPage, SESSION_ID } from "./session.fixtures";
const messages = (...ordinals: number[]) =>
  ordinals.map((ordinal) => ({ ...firstPage.items[0]!, id: `message-${ordinal}`, ordinal }));
const seven = { ...firstPage, items: messages(1, 2, 3, 4, 5, 6, 7), total: 7 };
const throughNine = messages(1, 2, 3, 4, 5, 6, 7, 8, 9);

beforeEach(() => {
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});
it("serializes forward pagination and tail waiting, appending each message once", async () => {
  const mock = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce({ ...seven, total: 10 })
    .mockResolvedValueOnce({ ...seven, items: messages(8, 9, 10), total: 10 })
    .mockImplementation(() => new Promise(() => {}));
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(7));
  expect(mock).toHaveBeenCalledTimes(1);
  await act(() => hook.result.current.loadMore());
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(3));
  expect(mock.mock.calls.map((call) => call[1])).toEqual([
    { after: 0, limit: 500 },
    { after: 7, limit: 500 },
    { after: 10, limit: 500, wait: true, revision: seven.revision },
  ]);
  expect(hook.result.current.context?.items).toEqual(messages(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
  hook.unmount();
  expect(mock.mock.calls[2]![2]!.aborted).toBe(true);
});
it("preserves timeline items when a poll only updates session state", async () => {
  let finishPoll!: (page: typeof firstPage) => void;
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce(firstPage)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPoll = resolve;
        }),
    )
    .mockImplementation(() => new Promise(() => {}));
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const items = hook.result.current.context!.items;
  await act(async () => {
    finishPoll({
      ...firstPage,
      items: [],
      session: { ...firstPage.session, title: "Updated title" },
    });
  });
  expect(hook.result.current.context?.items).toBe(items);
  expect(hook.result.current.context?.session.title).toBe("Updated title");
  hook.unmount();
});
it("retries a failed tail poll without waiting before resuming long polling", async () => {
  vi.useFakeTimers();
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce(seven)
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce({ ...seven, items: [] })
    .mockImplementation(() => new Promise(() => {}));
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await flush();
  expect(hook.result.current.readerRetrying).toBe(true);

  await act(() => vi.advanceTimersByTimeAsync(1_200));
  const poll = request.mock.calls[1]![1];
  expect(poll).toEqual({
    after: 7,
    limit: 500,
    wait: true,
    revision: seven.revision,
  });
  expect(request.mock.calls.slice(2).map((call) => call[1])).toEqual([
    { after: 7, limit: 500 },
    poll,
  ]);
  expect(hook.result.current.context?.items).toEqual(seven.items);
  expect(hook.result.current.readerError).toBeNull();
  expect(hook.result.current.readerRetrying).toBe(false);
});

it("reloads once from zero when refresh or poll finds an out-of-range ordinal", async () => {
  for (const operation of ["refresh", "poll"] as const) {
    try {
      const cache = new SessionCache(new SessionMessageCache(), undefined);
      const mock = vi
        .spyOn(api, "messages")
        .mockResolvedValueOnce({
          ...firstPage,
          items: throughNine,
          total: operation === "refresh" ? 10 : 9,
        })
        .mockRejectedValueOnce(new ApiClientError(400, "ordinal_out_of_range", "rewritten"))
        .mockImplementationOnce(async () => {
          expect(cache.messages(SESSION_ID)).toBeNull();
          return firstPage;
        });
      const hook = renderHook(() => useSessionReader(SESSION_ID, cache));
      if (operation === "refresh") {
        await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(9));
        await act(() => hook.result.current.refreshLatest());
      }
      await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(1));
      expect(mock).toHaveBeenCalledTimes(4);
      expect(mock.mock.calls[1]![1]).toEqual(
        operation === "poll"
          ? { after: 9, limit: 500, wait: true, revision: firstPage.revision }
          : { after: 9, limit: 500 },
      );
      expect(mock.mock.calls[2]![1]).toEqual({ after: 0, limit: 500 });
      expect(hook.result.current.context?.items).toBe(firstPage.items);
    } finally {
      cleanup();
      vi.restoreAllMocks();
    }
  }
});

it("refreshes during history pagination and appends even when the cache rejects the snapshot", async () => {
  const first = { ...firstPage, total: 3 };
  const second = { ...first.items[0]!, id: "second", ordinal: 2 };
  const third = { ...second, id: "third", ordinal: 3 };
  const cache = new SessionCache(
    new SessionMessageCache(JSON.stringify(first).length * 2),
    undefined,
  );
  let finishOldPage!: (page: typeof firstPage) => void;
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOldPage = resolve;
        }),
    )
    .mockResolvedValueOnce({ ...first, items: [second] })
    .mockResolvedValueOnce({ ...first, items: [third] });
  const hook = renderHook(() => useSessionReader(SESSION_ID, cache));
  await waitFor(() => expect(hook.result.current.context?.items).toBe(first.items));
  expect(cache.messages(SESSION_ID)).toBe(first);
  act(() => {
    void hook.result.current.loadMore();
  });
  await act(() => hook.result.current.refreshLatest());
  expect(request.mock.calls[1]![2]!.aborted).toBe(true);
  expect(request.mock.calls[2]![1]).toEqual({ after: 1, limit: 500 });
  expect(cache.messages(SESSION_ID)).toBeNull();
  await act(async () => {
    finishOldPage({ ...first, items: [second] });
  });
  expect(hook.result.current.context?.items).toEqual([...first.items, second]);

  await act(() => hook.result.current.loadMore());
  expect(request.mock.calls[3]![1]).toEqual({ after: 2, limit: 500 });
  expect(cache.messages(SESSION_ID)).toBeNull();
  expect(hook.result.current.context?.items).toEqual([...first.items, second, third]);
});
it("cancels tail waiting while hidden and resumes on visibility", async () => {
  const mock = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce(firstPage)
    .mockImplementation(() => new Promise(() => {}));
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
  setHidden(true);
  expect(mock.mock.calls[1]![2]!.aborted).toBe(true);
  setHidden(false);
  await waitFor(() => expect(mock).toHaveBeenCalledTimes(3));
  hook.unmount();
});

function setHidden(hidden: boolean) {
  act(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

it("resumes page and poll backoff after visibility returns", async () => {
  const cases = [
    ["page", new Error("Offline")],
    ["page", new ApiClientError(429, "capacity", "Busy")],
    ["poll", new ApiClientError(503, "unavailable", "Unavailable")],
  ] as const;
  for (const [operation, error] of cases) {
    try {
      vi.useFakeTimers();
      const request = vi
        .spyOn(api, "messages")
        .mockResolvedValueOnce({ ...seven, total: operation === "page" ? 10 : 7 })
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce({ ...seven, items: messages(8, 9), total: 10 });
      const hook = renderHook(() => useSessionReader(SESSION_ID));
      await flush();
      if (operation === "page") {
        act(() => {
          void hook.result.current.loadMore();
        });
        await flush();
      }
      expect(hook.result.current.readerRetrying).toBe(true);
      setHidden(true);
      await flush();
      expect(request.mock.calls[1]![2]!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(request).toHaveBeenCalledTimes(2);
      setHidden(false);
      await flush();
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls[2]![1]).toEqual(request.mock.calls[1]![1]);
      expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(9);
      expect(hook.result.current.context?.items).toEqual(throughNine);
      expect(hook.result.current.readerError).toBeNull();
      expect(hook.result.current.readerRetrying).toBe(false);
    } finally {
      cleanup();
      vi.useRealTimers();
      vi.restoreAllMocks();
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
    }
  }
});

it("resumes an interrupted history page without retriggering its sentinel", async () => {
  let finishOldPage!: (page: typeof firstPage) => void;
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce({ ...seven, total: 10 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOldPage = resolve;
        }),
    )
    .mockResolvedValueOnce({ ...seven, items: messages(8, 9), total: 10 });
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(7));
  act(() => {
    void hook.result.current.loadMore();
  });
  setHidden(true);
  expect(request.mock.calls[1]![2]!.aborted).toBe(true);
  setHidden(false);
  await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(9));
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2]![1]).toEqual({ after: 7, limit: 500 });
  await act(async () => {
    finishOldPage({ ...seven, items: messages(8), total: 10 });
  });
  expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(9);
  expect(hook.result.current.context?.items).toEqual(throughNine);
});

it("keeps terminal errors stopped after visibility changes", async () => {
  const request = vi
    .spyOn(api, "messages")
    .mockRejectedValue(new ApiClientError(400, "invalid_query", "Invalid query"));
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await waitFor(() => expect(hook.result.current.readerError).toBe("Invalid query"));
  setHidden(true);
  setHidden(false);
  await flush();
  expect(request).toHaveBeenCalledOnce();
  expect(hook.result.current.readerRetrying).toBe(false);
});

it("discards suspended pagination when switching sessions while hidden", async () => {
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce({ ...seven, total: 10 })
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ ...firstPage, total: 2 });
  const hook = renderHook(({ id }) => useSessionReader(id), { initialProps: { id: SESSION_ID } });
  await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(7));
  act(() => {
    void hook.result.current.loadMore();
  });
  setHidden(true);
  hook.rerender({ id: "another-session" });
  setHidden(false);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(request.mock.calls[2]![0]).toBe("another-session");
  expect(request.mock.calls[2]![1]).toEqual({ after: 0, limit: 500 });
});
