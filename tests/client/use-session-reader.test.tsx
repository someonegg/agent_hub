// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { SessionDetailResponse, UpdateRevision } from "../../src/shared/api-contract";

import { api, ApiClientError } from "../../src/client/api/client";
import { SessionCache, SessionMessageCache } from "../../src/client/state/session-cache";
import { hasMoreMessages, useSessionReader } from "../../src/client/state/use-session-reader";
import { firstPage, SESSION_ID } from "./session.fixtures";

const messages = (...ordinals: number[]) =>
  ordinals.map((ordinal) => ({ ...firstPage.items[0]!, id: `message-${ordinal}`, ordinal }));
const seven = { ...firstPage, items: messages(1, 2, 3, 4, 5, 6, 7), total: 7 };
const throughNine = messages(1, 2, 3, 4, 5, 6, 7, 8, 9);

function detailFrom(
  overrides: Partial<SessionDetailResponse> = {},
  rev = "2".repeat(43),
): SessionDetailResponse {
  return {
    session: overrides.session ?? firstPage.session,
    interaction: overrides.interaction ?? firstPage.interaction,
    revision: (overrides.revision ?? rev) as UpdateRevision,
    total: overrides.total ?? firstPage.total,
  };
}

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

function renderReader(cache?: SessionCache, initialDetail?: SessionDetailResponse | null) {
  return renderHook(
    ({ detail }: { detail?: SessionDetailResponse | null }) =>
      useSessionReader(SESSION_ID, detail, cache),
    { initialProps: { detail: initialDetail } },
  );
}

beforeEach(() => {
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});

it("opens cached sessions with zero /messages requests and merges metadata-only updates in place", async () => {
  const cache = new SessionCache(new SessionMessageCache(), undefined);
  cache.storeMessages(SESSION_ID, firstPage);
  const request = vi.spyOn(api, "messages");

  const hook = renderReader(cache);
  await flush();
  expect(request).not.toHaveBeenCalled();
  const initialItems = hook.result.current.context!.items;

  const updated = detailFrom({
    session: { ...firstPage.session, title: "Updated title" },
    interaction: { ...firstPage.interaction, attachCommand: "tmux attach -t next" },
    total: firstPage.total,
  });
  hook.rerender({ detail: updated });
  await flush();
  expect(request).not.toHaveBeenCalled();
  expect(hook.result.current.context?.items).toBe(initialItems);
  expect(hook.result.current.context?.session.title).toBe("Updated title");
  expect(cache.messages(SESSION_ID)?.revision).toBe(updated.revision);
  hook.unmount();
});

it("keeps tailing through partial ranges and defers fetching while paging history", async () => {
  let finishSync!: (page: typeof seven) => void;
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce({ ...seven, total: 10 })
    .mockResolvedValueOnce({ ...seven, items: messages(8, 9, 10), total: 14 });

  const nonTail = renderReader();
  await waitFor(() => expect(nonTail.result.current.context?.items.at(-1)?.ordinal).toBe(7));
  expect(hasMoreMessages(nonTail.result.current.context)).toBe(true);
  await act(() => nonTail.result.current.loadMore());
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]![1]).toEqual({ after: 7, limit: 500 });
  expect(nonTail.result.current.context?.items.at(-1)?.ordinal).toBe(10);
  expect(nonTail.result.current.tailing).toBe(false);
  const itemsAfterPage = nonTail.result.current.context!.items;
  // Watch catches up to 14 after paging reached 10/10 of the older snapshot; must remain manual.
  nonTail.rerender({ detail: detailFrom({ total: 14 }, "2".repeat(43)) });
  await flush();
  expect(request).toHaveBeenCalledTimes(2);
  expect(nonTail.result.current.tailing).toBe(false);
  expect(nonTail.result.current.context?.items).toBe(itemsAfterPage);
  expect(nonTail.result.current.context?.total).toBe(14);
  expect(hasMoreMessages(nonTail.result.current.context)).toBe(true);
  nonTail.unmount();

  request.mockReset();
  request
    .mockResolvedValueOnce(seven)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSync = resolve;
        }),
    )
    .mockResolvedValueOnce({ ...seven, items: messages(9), total: 100 });
  const cache = new SessionCache(new SessionMessageCache(), undefined);
  const tail = renderReader(cache);
  await waitFor(() => expect(tail.result.current.context?.items.at(-1)?.ordinal).toBe(7));
  expect(hasMoreMessages(tail.result.current.context)).toBe(false);

  const growthDetail = detailFrom({ total: 9 }, "3".repeat(43));
  tail.rerender({ detail: growthDetail });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[1]![1]).toEqual({ after: 7, limit: 500 });
  expect(hasMoreMessages(tail.result.current.context)).toBe(true);
  expect(tail.result.current.tailing).toBe(true);
  expect(tail.result.current.readerLoading).toBe(false);
  expect(cache.messages(SESSION_ID)?.revision).toBe(growthDetail.revision);
  expect(tail.result.current.context?.total).toBe(9);

  await act(async () => {
    finishSync({ ...seven, items: messages(8), total: 8 });
  });
  expect(request.mock.calls.map(([, query]) => query?.after)).toEqual([0, 7, 8]);
  expect(tail.result.current.tailing).toBe(true);
  expect(tail.result.current.context?.items).toEqual(throughNine);
  expect(tail.result.current.context?.total).toBe(9);
  expect(cache.messages(SESSION_ID)?.revision).toBe(growthDetail.revision);
  tail.unmount();
});

it("preserves watch metadata regardless of /messages arrival order and triggers tail sync when open finishes behind detail", async () => {
  let finishOpen!: (page: typeof seven) => void;
  const request = vi
    .spyOn(api, "messages")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOpen = resolve;
        }),
    )
    .mockResolvedValueOnce({
      ...seven,
      items: messages(8, 9),
      total: 9,
      session: { ...seven.session, title: "Stale message title" },
      revision: "4".repeat(43) as UpdateRevision,
    });

  const cache = new SessionCache(new SessionMessageCache(), undefined);
  const watchDetail = detailFrom(
    {
      session: { ...seven.session, title: "Watch title" },
      interaction: { ...seven.interaction, attachCommand: "tmux attach -t watch" },
      total: 9,
    },
    "5".repeat(43),
  );
  const hook = renderReader(cache, watchDetail);
  await flush();
  expect(request).toHaveBeenCalledTimes(1);

  // open returns older total=7 while watchDetail already reports total=9
  await act(async () => {
    finishOpen({
      ...seven,
      session: { ...seven.session, title: "Old open title" },
    });
  });

  // Automatically triggers sync to catch up 8..9 and keeps watch metadata
  await waitFor(() => expect(hook.result.current.context?.items).toEqual(throughNine));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]![1]).toEqual({ after: 7, limit: 500 });
  expect(hook.result.current.context?.session.title).toBe("Watch title");
  expect(hook.result.current.context?.interaction.attachCommand).toBe("tmux attach -t watch");
  hook.unmount();
});

it("reloads once from zero when sync finds an out-of-range ordinal", async () => {
  const cache = new SessionCache(new SessionMessageCache(), undefined);
  cache.storeMessages(SESSION_ID, { ...firstPage, items: throughNine, total: 9 });
  const resetWatch = vi.fn();
  const mock = vi
    .spyOn(api, "messages")
    .mockRejectedValueOnce(new ApiClientError(400, "ordinal_out_of_range", "rewritten"))
    .mockImplementationOnce(async () => {
      expect(cache.messages(SESSION_ID)).toBeNull();
      return firstPage;
    });
  const hook = renderHook(
    ({ detail }: { detail?: SessionDetailResponse | null }) =>
      useSessionReader(SESSION_ID, detail, cache, 9, resetWatch),
    { initialProps: { detail: detailFrom({ total: 10 }, "2".repeat(43)) } },
  );
  await waitFor(() => expect(hook.result.current.context?.items.at(-1)?.ordinal).toBe(1));
  expect(resetWatch).toHaveBeenCalledTimes(1);
  expect(mock).toHaveBeenCalledTimes(2);
  expect(mock.mock.calls[0]![1]).toEqual({ after: 9, limit: 500 });
  expect(mock.mock.calls[1]![1]).toEqual({ after: 0, limit: 500 });
  expect(hook.result.current.context?.total).toBe(firstPage.total);
  expect(hook.result.current.tailing).toBe(true);
  hook.unmount();
});

it("initializes from the first range and ignores metadata from subsequent ranges", async () => {
  const initialPage = { ...firstPage, total: 3 };
  vi.spyOn(api, "messages")
    .mockResolvedValueOnce(initialPage)
    .mockResolvedValueOnce({
      ...seven,
      session: { ...seven.session, title: "Ignored range title" },
      interaction: { ...seven.interaction, attachCommand: "ignored" },
      revision: "7".repeat(43) as UpdateRevision,
      items: messages(2),
    });
  const hook = renderHook(() => useSessionReader(SESSION_ID));
  await flush();
  await act(() => hook.result.current.loadMore());
  expect(hook.result.current.context).toEqual({
    ...initialPage,
    items: [...initialPage.items, ...messages(2)],
  });
});

it("uses the ordinal at watch request time to detect a shortened history", async () => {
  const cache = new SessionCache(new SessionMessageCache(0), undefined);
  const resetWatch = vi.fn();
  const request = vi
    .spyOn(api, "messages")
    .mockResolvedValueOnce(seven)
    .mockResolvedValueOnce({ ...seven, items: messages(8, 9), total: 9 })
    .mockResolvedValueOnce({ ...seven, items: messages(1, 2), total: 2 });
  const hook = renderHook(
    ({ detail, ordinal }: { detail: SessionDetailResponse | undefined; ordinal: number }) =>
      useSessionReader(SESSION_ID, detail, cache, ordinal, resetWatch),
    { initialProps: { detail: undefined as SessionDetailResponse | undefined, ordinal: 0 } },
  );
  await flush();
  hook.rerender({ detail: detailFrom({ total: 9 }), ordinal: 7 });
  await flush();
  expect(cache.messages(SESSION_ID)).toBeNull();
  expect(cache.loadedOrdinal(SESSION_ID)).toBe(9);

  // This watch started when only seven messages were loaded.
  hook.rerender({ detail: detailFrom({ total: 7 }, "3".repeat(43)), ordinal: 7 });
  await flush();
  expect(hook.result.current.context?.items).toEqual(throughNine);
  expect(hook.result.current.context?.total).toBe(7);
  expect(request).toHaveBeenCalledTimes(2);
  expect(resetWatch).not.toHaveBeenCalled();

  hook.rerender({ detail: detailFrom({ total: 2 }, "4".repeat(43)), ordinal: 9 });
  await flush();
  expect(resetWatch).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.map(([, query]) => query?.after)).toEqual([0, 7, 0]);
  expect(hook.result.current.context?.items).toEqual(messages(1, 2));
  expect(hook.result.current.context?.total).toBe(2);
  expect(hook.result.current.tailing).toBe(true);
});

it("restarts once when an expected range is empty, accepts empty history, and stops on repeated mismatch", async () => {
  const cases = [
    {
      restart: { ...seven, items: messages(1), total: 1 },
      expectedError: null,
      expectedTotal: 1,
      expectedItems: messages(1),
      expectedTailing: true,
    },
    {
      restart: { ...seven, items: [], total: 0 },
      expectedError: null,
      expectedTotal: 0,
      expectedItems: [],
      expectedTailing: true,
    },
    {
      restart: { ...seven, items: [], total: 7 },
      expectedError: "Expected messages but received an empty range",
      expectedTotal: null,
      expectedItems: null,
      expectedTailing: false,
    },
  ];
  for (const testCase of cases) {
    const resetWatch = vi.fn();
    const request = vi
      .spyOn(api, "messages")
      .mockResolvedValueOnce({ ...seven, total: 9 })
      .mockResolvedValueOnce({ ...seven, items: [] })
      .mockResolvedValueOnce(testCase.restart);
    const hook = renderHook(() =>
      useSessionReader(SESSION_ID, undefined, undefined, 0, resetWatch),
    );
    try {
      await flush();
      await act(() => hook.result.current.loadMore());
      expect(resetWatch).toHaveBeenCalledTimes(1);
      expect(request.mock.calls.map(([, query]) => query?.after)).toEqual([0, 7, 0]);
      expect(hook.result.current.readerError).toBe(testCase.expectedError);
      if (testCase.expectedTotal === null) {
        expect(hook.result.current.context).toBeNull();
      } else {
        expect(hook.result.current.context?.items).toEqual(testCase.expectedItems);
        expect(hook.result.current.context?.total).toBe(testCase.expectedTotal);
        expect(hook.result.current.tailing).toBe(testCase.expectedTailing);
      }
    } finally {
      hook.unmount();
      request.mockRestore();
    }
  }
});

it("enters missing state and skips message reads when sessionDetail is null", async () => {
  const cache = new SessionCache(new SessionMessageCache(), undefined);
  cache.storeMessages(SESSION_ID, firstPage);
  cache.storeReadingPosition(SESSION_ID, { mode: "bottom" });
  const request = vi.spyOn(api, "messages").mockImplementation(() => new Promise(() => {}));

  const hook = renderReader(cache);
  expect(hook.result.current.context).toBe(firstPage);

  hook.rerender({ detail: null });
  await flush();
  expect(hook.result.current.missing).toBe(true);
  expect(hook.result.current.context).toBeNull();
  expect(cache.messages(SESSION_ID)).toBeNull();
  expect(cache.readingPosition(SESSION_ID)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  hook.unmount();

  const alreadyMissing = renderHook(() => useSessionReader(SESSION_ID, null, cache));
  await flush();
  expect(alreadyMissing.result.current.missing).toBe(true);
  expect(alreadyMissing.result.current.context).toBeNull();
  expect(request).not.toHaveBeenCalled();
  alreadyMissing.unmount();
});

it("resumes interrupted page and sync backoff after visibility returns", async () => {
  const cases = [
    ["page", new Error("Offline")],
    ["page", new ApiClientError(429, "capacity", "Busy")],
    ["sync", new ApiClientError(503, "unavailable", "Unavailable")],
  ] as const;
  for (const [kind, error] of cases) {
    try {
      vi.useFakeTimers();
      const request = vi
        .spyOn(api, "messages")
        .mockResolvedValueOnce({ ...seven, total: kind === "page" ? 10 : 7 })
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce({ ...seven, items: messages(8, 9), total: 10 });
      const hook = renderReader();
      await flush();
      if (kind === "page") {
        act(() => {
          void hook.result.current.loadMore();
        });
      } else {
        hook.rerender({ detail: detailFrom({ total: 9 }, "2".repeat(43)) });
      }
      await flush();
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
      expect(request.mock.calls[2]![1]).toEqual({ after: 7, limit: 500 });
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
  expect(hook.result.current.context?.items).toEqual(throughNine);
});

it("keeps terminal errors stopped after visibility changes and incoming sessionDetail updates", async () => {
  const request = vi
    .spyOn(api, "messages")
    .mockRejectedValue(new ApiClientError(400, "invalid_query", "Invalid query"));
  const hook = renderReader();
  await waitFor(() => expect(hook.result.current.readerError).toBe("Invalid query"));
  setHidden(true);
  setHidden(false);
  hook.rerender({ detail: detailFrom({ total: 5 }, "2".repeat(43)) });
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
