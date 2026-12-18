// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionMessagesResponse } from "../../src/shared/api-contract";

import {
  captureReadingPosition,
  type ReadingPosition,
  restoreReadingPosition,
} from "../../src/client/components/scroll-position";
import { SessionReader } from "../../src/client/components/SessionReader";
import { SessionPage } from "../../src/client/SessionPage";
import { SessionCache, SessionMessageCache } from "../../src/client/state/session-cache";
import { firstPage, SESSION_ID } from "./session.fixtures";

vi.mock("../../src/client/components/SessionInteraction", () => ({
  SessionInteraction: () => null,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubSyncAnimationFrame() {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
}

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 600,
    width: 600,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

function makeScrollContainer(options: {
  scrollHeight: number;
  clientHeight: number;
  scrollTop?: number;
  items?: Array<{ id: string; ordinal: number; top: number; height: number }>;
}) {
  const container = document.createElement("div");
  let scrollTop = options.scrollTop ?? 0;
  Object.defineProperty(container, "scrollHeight", {
    configurable: true,
    value: options.scrollHeight,
  });
  Object.defineProperty(container, "clientHeight", {
    configurable: true,
    value: options.clientHeight,
  });
  Object.defineProperty(container, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  container.getBoundingClientRect = () => rect(0, options.clientHeight);
  const scrollTo = vi.fn((arg?: ScrollToOptions | number, y?: number) => {
    if (typeof arg === "number") scrollTop = y ?? arg;
    else if (arg && typeof arg.top === "number") scrollTop = arg.top;
  });
  container.scrollTo = scrollTo as unknown as typeof container.scrollTo;

  for (const item of options.items ?? []) {
    const li = document.createElement("li");
    li.dataset.itemId = item.id;
    li.dataset.itemOrdinal = String(item.ordinal);
    li.getBoundingClientRect = () => rect(item.top - scrollTop, item.height);
    container.appendChild(li);
  }
  return { container, scrollTo, getScrollTop: () => scrollTop };
}

function withScrollMetrics(
  getScrollHeight: () => number,
  clientHeight: number,
  run: () => void,
): void {
  const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.classList.contains("message-scroll") ? getScrollHeight() : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return this.classList.contains("message-scroll") ? clientHeight : 0;
    },
  });
  try {
    run();
  } finally {
    if (scrollHeightDesc)
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeightDesc);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    if (clientHeightDesc)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeightDesc);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  }
}

function makeMessage(
  ordinal: number,
  role: "user" | "assistant" = "assistant",
  markdown = `Message ${ordinal}`,
): SessionMessagesResponse["items"][number] {
  return {
    kind: "message",
    id: `msg-${ordinal}`,
    ordinal,
    timestamp: null,
    role,
    phase: role === "assistant" ? "response" : null,
    itemType: null,
    markdown,
  };
}

function makeContext(overrides: Partial<SessionMessagesResponse> = {}): SessionMessagesResponse {
  const items = overrides.items ?? [
    makeMessage(1, "user", "First"),
    makeMessage(2, "assistant", "Second"),
  ];
  return {
    ...firstPage,
    items,
    total: items.at(-1)?.ordinal ?? 0,
    ...overrides,
  };
}

function readerElement(props: {
  context?: SessionMessagesResponse;
  readingPosition?: ReadingPosition | null;
  onReadingPositionChange?: (position: ReadingPosition) => void;
}) {
  return (
    <SessionReader
      context={props.context ?? makeContext()}
      readingPosition={props.readingPosition}
      onReadingPositionChange={props.onReadingPositionChange}
      readerLoading={false}
      readerBusy={false}
      onLoadMore={vi.fn()}
    />
  );
}

describe("reading position helpers", () => {
  it("captures and restores an anchored timeline item across layout shifts", () => {
    const before = makeScrollContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 420,
      items: [
        { id: "msg-1", ordinal: 1, top: 100, height: 250 },
        { id: "msg-2", ordinal: 2, top: 380, height: 300 },
        { id: "msg-3", ordinal: 3, top: 700, height: 300 },
      ],
    });

    const saved = captureReadingPosition(before.container, false);
    expect(saved).toEqual({
      mode: "anchor",
      itemId: "msg-2",
      ordinal: 2,
      offsetTop: -40,
      scrollTop: 420,
    });

    // Suppose msg-1 grew by 80px on re-open so msg-2 moved from top=380 to top=460.
    const after = makeScrollContainer({
      scrollHeight: 2080,
      clientHeight: 500,
      scrollTop: 0,
      items: [
        { id: "msg-1", ordinal: 1, top: 100, height: 330 },
        { id: "msg-2", ordinal: 2, top: 460, height: 300 },
        { id: "msg-3", ordinal: 3, top: 780, height: 300 },
      ],
    });

    expect(restoreReadingPosition(after.container, saved, false)).toBe("restored");
    expect(after.getScrollTop()).toBe(500);
    expect(after.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: "instant" });
  });

  it("restores exact anchors via CSS.escape when available and falls back for NUL ids", () => {
    const cssEscape = vi.fn((value: string) =>
      value
        .replace(/([\\"\[\]:.\s])/g, "\\$1")
        .replace(/^(\d)/, (_, digit: string) => `\\${digit.charCodeAt(0).toString(16)} `),
    );
    vi.stubGlobal("CSS", { escape: cssEscape });

    const cases = [
      { id: 'msg-"a\\b"', expectEscape: true },
      { id: "0-leading-digit", expectEscape: true },
      { id: "msg-\0-null", expectEscape: false },
    ];

    for (const { id, expectEscape } of cases) {
      cssEscape.mockClear();
      const target = makeScrollContainer({
        scrollHeight: 2000,
        clientHeight: 500,
        scrollTop: 0,
        items: [
          { id: "msg-1", ordinal: 1, top: 100, height: 200 },
          { id, ordinal: 2, top: 460, height: 300 },
        ],
      });
      const saved: ReadingPosition = {
        mode: "anchor",
        itemId: id,
        ordinal: 2,
        offsetTop: -40,
        scrollTop: 420,
      };

      expect(restoreReadingPosition(target.container, saved, false)).toBe("restored");
      expect(target.getScrollTop()).toBe(500);
      if (expectEscape) expect(cssEscape).toHaveBeenCalledWith(id);
      else expect(cssEscape).not.toHaveBeenCalled();
    }
  });

  it("aligns to the anchor top when the anchored item shrank past the saved intra-item offset", () => {
    const collapsed = makeScrollContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 0,
      items: [
        { id: "plan-1", ordinal: 1, top: 200, height: 60 },
        { id: "msg-2", ordinal: 2, top: 280, height: 1200 },
      ],
    });

    // Saved while plan-1 was expanded and scrolled 800px inside it.
    const saved: ReadingPosition = {
      mode: "anchor",
      itemId: "plan-1",
      ordinal: 1,
      offsetTop: -800,
      scrollTop: 1000,
    };

    expect(restoreReadingPosition(collapsed.container, saved, false)).toBe("restored");
    expect(collapsed.getScrollTop()).toBe(200);
  });

  it("captures bottom mode when near the end of a fully loaded session and skips when truncated", () => {
    const atEnd = makeScrollContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 980,
      items: [{ id: "msg-1", ordinal: 1, top: 100, height: 1300 }],
    });

    const saved = captureReadingPosition(atEnd.container, false);
    expect(saved).toEqual({ mode: "bottom" });

    // Uncached reload with more pages (hasMore=true): do not auto-scroll.
    const truncated = makeScrollContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 0,
      items: [{ id: "msg-1", ordinal: 1, top: 100, height: 1300 }],
    });
    expect(restoreReadingPosition(truncated.container, saved, true)).toBe("skipped");
    expect(truncated.scrollTo).not.toHaveBeenCalled();

    // Fully loaded session: restore to bottom.
    expect(restoreReadingPosition(truncated.container, saved, false)).toBe("bottom");
    expect(truncated.scrollTo).toHaveBeenCalledWith({ top: 1500, behavior: "instant" });
  });

  it("skips restoring an anchor that is outside the currently loaded first page", () => {
    const firstPageOnly = makeScrollContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 0,
      items: [
        { id: "msg-1", ordinal: 1, top: 100, height: 200 },
        { id: "msg-2", ordinal: 2, top: 320, height: 200 },
      ],
    });

    const saved: ReadingPosition = {
      mode: "anchor",
      itemId: "msg-450",
      ordinal: 450,
      offsetTop: -12,
      scrollTop: 9000,
    };

    expect(restoreReadingPosition(firstPageOnly.container, saved, true)).toBe("skipped");
    expect(firstPageOnly.scrollTo).not.toHaveBeenCalled();
  });

  it("falls back to nearest ordinal or clamped scrollTop when the saved anchor id is gone", () => {
    const withNearest = makeScrollContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 0,
      items: [
        { id: "msg-1", ordinal: 1, top: 100, height: 200 },
        { id: "msg-5", ordinal: 5, top: 450, height: 200 },
      ],
    });

    const saved: ReadingPosition = {
      mode: "anchor",
      itemId: "msg-3-removed",
      ordinal: 3,
      offsetTop: 0,
      scrollTop: 300,
    };

    expect(restoreReadingPosition(withNearest.container, saved, false)).toBe("restored");
    expect(withNearest.getScrollTop()).toBe(450);

    const withoutHigherOrdinal = makeScrollContainer({
      scrollHeight: 800,
      clientHeight: 500,
      scrollTop: 0,
      items: [{ id: "msg-1", ordinal: 1, top: 100, height: 200 }],
    });
    expect(
      restoreReadingPosition(
        withoutHigherOrdinal.container,
        { mode: "anchor", itemId: "msg-9", ordinal: 9, offsetTop: 0, scrollTop: 900 },
        false,
      ),
    ).toBe("restored");
    expect(withoutHigherOrdinal.getScrollTop()).toBe(300);
  });

  it("captures and restores offset mode, skipping out-of-range offsets when hasMore is true", () => {
    const emptyTimeline = makeScrollContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 350,
    });
    expect(captureReadingPosition(emptyTimeline.container, true)).toEqual({
      mode: "offset",
      scrollTop: 350,
    });

    const shorter = makeScrollContainer({
      scrollHeight: 1000,
      clientHeight: 500,
      scrollTop: 0,
    });
    expect(
      restoreReadingPosition(shorter.container, { mode: "offset", scrollTop: 800 }, true),
    ).toBe("skipped");
    expect(shorter.scrollTo).not.toHaveBeenCalled();

    expect(
      restoreReadingPosition(shorter.container, { mode: "offset", scrollTop: 350 }, true),
    ).toBe("restored");
    expect(shorter.getScrollTop()).toBe(350);
  });
});

describe("SessionReader reading position integration", () => {
  it("starts at top when no position is saved, saves on scroll, and restores on reopen", () => {
    stubSyncAnimationFrame();

    let saved: ReadingPosition | null = null;
    const context = makeContext();
    const save = (pos: ReadingPosition) => {
      saved = pos;
    };

    withScrollMetrics(
      () => 2000,
      500,
      () => {
        const firstMount = render(
          readerElement({ context, readingPosition: saved, onReadingPositionChange: save }),
        );

        const scroll = firstMount.container.querySelector<HTMLDivElement>(".message-scroll")!;
        scroll.getBoundingClientRect = () => rect(0, 500);
        const firstItems = scroll.querySelectorAll<HTMLElement>("[data-item-id]");
        firstItems[0]!.getBoundingClientRect = () => rect(80 - scroll.scrollTop, 300);
        firstItems[1]!.getBoundingClientRect = () => rect(400 - scroll.scrollTop, 600);

        scroll.scrollTop = 430;
        fireEvent.scroll(scroll);
        expect(saved).toEqual({
          mode: "anchor",
          itemId: "msg-2",
          ordinal: 2,
          offsetTop: -30,
          scrollTop: 430,
        });
        firstMount.unmount();

        const scrollToSpy = vi.spyOn(HTMLElement.prototype, "scrollTo");
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
          this: HTMLElement,
        ) {
          if (this.classList.contains("message-scroll")) return rect(0, 500);
          if (this.dataset.itemId === "msg-1") return rect(80, 300);
          if (this.dataset.itemId === "msg-2") return rect(400, 600);
          return rect(0, 0);
        });
        const secondMount = render(
          readerElement({ context, readingPosition: saved, onReadingPositionChange: save }),
        );
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 430, behavior: "instant" });
        secondMount.unmount();
      },
    );
  });

  it("does not overwrite a skipped out-of-range position unless the user scrolls", () => {
    stubSyncAnimationFrame();

    const onChange = vi.fn();
    const saved: ReadingPosition = {
      mode: "anchor",
      itemId: "msg-450",
      ordinal: 450,
      offsetTop: 0,
      scrollTop: 8000,
    };

    withScrollMetrics(
      () => 2000,
      500,
      () => {
        const view = render(
          readerElement({
            context: makeContext({ total: 10 }),
            readingPosition: saved,
            onReadingPositionChange: onChange,
          }),
        );
        view.unmount();
        expect(onChange).not.toHaveBeenCalled();

        // Once the user scrolls, the new position is recorded.
        const second = render(
          readerElement({
            context: makeContext({ total: 10 }),
            readingPosition: saved,
            onReadingPositionChange: onChange,
          }),
        );
        const secondScroll = second.container.querySelector<HTMLDivElement>(".message-scroll")!;
        secondScroll.scrollTop = 120;
        fireEvent.scroll(secondScroll);
        expect(onChange).toHaveBeenCalled();
        second.unmount();
      },
    );
  });

  it("preserves bottom mode when new items arrive before ResizeObserver scrolls", () => {
    const savedPositions: ReadingPosition[] = [];
    const onChange = (pos: ReadingPosition) => savedPositions.push(pos);
    let scrollHeight = 1000;
    const initialContext = makeContext();

    withScrollMetrics(
      () => scrollHeight,
      500,
      () => {
        const view = render(
          readerElement({
            context: initialContext,
            readingPosition: { mode: "bottom" },
            onReadingPositionChange: onChange,
          }),
        );

        // Simulate a new message arriving and growing scrollHeight before ResizeObserver runs.
        scrollHeight = 1300;
        view.rerender(
          readerElement({
            context: makeContext({
              items: [...initialContext.items, makeMessage(3, "assistant", "Third")],
            }),
            readingPosition: { mode: "bottom" },
            onReadingPositionChange: onChange,
          }),
        );

        // Appending items must not overwrite bottom mode on rerender, and unmounting still saves bottom.
        expect(savedPositions).toEqual([]);
        view.unmount();
        expect(savedPositions).toEqual([{ mode: "bottom" }]);
      },
    );
  });

  it("keeps following new output after restoring bottom mode, without jumping on header expansion", () => {
    let resizeCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    let scrollHeight = 1000;
    let headerHeight = 120;
    const scrollToSpy = vi.spyOn(HTMLElement.prototype, "scrollTo");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return rect(0, this.classList.contains("reader-header") ? headerHeight : 0);
    });
    const resize = () => act(() => resizeCallback?.([], {} as ResizeObserver));

    withScrollMetrics(
      () => scrollHeight,
      500,
      () => {
        const view = render(readerElement({ readingPosition: { mode: "bottom" } }));
        scrollToSpy.mockClear();
        resize();
        expect(scrollToSpy).not.toHaveBeenCalled();

        headerHeight = 200;
        scrollHeight = 1080;
        resize();
        expect(scrollToSpy).not.toHaveBeenCalled();

        scrollHeight = 1480;
        resize();
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 1480, behavior: "instant" });
        view.unmount();
      },
    );
  });

  it("preserves the bottom gap as the viewport shrinks and grows", () => {
    for (const gap of [0, 72, 96, 180]) {
      try {
        let resizeCallback: ResizeObserverCallback | undefined;
        vi.stubGlobal(
          "ResizeObserver",
          class {
            constructor(callback: ResizeObserverCallback) {
              resizeCallback = callback;
            }
            observe() {}
            disconnect() {}
          },
        );
        let scrollHeight = 1000;
        withScrollMetrics(
          () => scrollHeight,
          500,
          () => {
            const view = render(readerElement({}));
            const scroll = view.container.querySelector<HTMLDivElement>(".message-scroll")!;
            vi.spyOn(scroll, "scrollTo").mockImplementation((options) => {
              scroll.scrollTop = (options as ScrollToOptions).top ?? scroll.scrollTop;
            });
            scroll.scrollTop = 500 - gap;
            fireEvent.scroll(scroll);

            const resize = (contentHeight: number, viewportHeight: number) => {
              scrollHeight = contentHeight;
              Object.defineProperty(scroll, "clientHeight", {
                configurable: true,
                value: viewportHeight,
              });
              // The browser can clamp scrollTop before ResizeObserver runs.
              scroll.scrollTop = Math.min(scroll.scrollTop, contentHeight - viewportHeight);
              fireEvent.scroll(scroll);
              act(() => {
                resizeCallback?.([], {} as ResizeObserver);
              });
            };

            // A window resize can also reflow the message text.
            resize(1100, 250);
            expect(scroll.scrollTop).toBe(850 - gap);

            resize(1000, 500);
            expect(scroll.scrollTop).toBe(500 - gap);
            view.unmount();
          },
        );
      } finally {
        cleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    }
  });

  it("does not write back reading position when an open session becomes missing", async () => {
    const cache = new SessionCache(new SessionMessageCache(), undefined);
    cache.storeMessages(SESSION_ID, makeContext());
    cache.storeReadingPosition(SESSION_ID, { mode: "bottom" });

    const view = render(<SessionPage sessionId={SESSION_ID} cache={cache} />);
    expect(view.container.querySelector(".message-scroll")).not.toBeNull();
    view.rerender(<SessionPage sessionId={SESSION_ID} sessionDetail={null} cache={cache} />);
    await waitFor(() => {
      expect(view.container.querySelector(".message-scroll")).toBeNull();
      expect(view.getByRole("alert")).toBeInTheDocument();
    });
    expect(cache.readingPosition(SESSION_ID)).toBeNull();
    view.unmount();
  });

  it("re-evaluates follow mode after paginating the last page", () => {
    stubSyncAnimationFrame();
    let resizeCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    let scrollHeight = 1000;
    let saved: ReadingPosition | null = null;
    const scrollToSpy = vi.spyOn(HTMLElement.prototype, "scrollTo");
    const first = makeContext({ total: 3 });

    withScrollMetrics(
      () => scrollHeight,
      500,
      () => {
        const paginateLastPage = (finalHeight: number) => {
          scrollHeight = 1000;
          saved = null;
          const onReadingPositionChange = (pos: ReadingPosition) => {
            saved = pos;
          };
          const view = render(readerElement({ context: first, onReadingPositionChange }));
          const scroll = view.container.querySelector<HTMLDivElement>(".message-scroll")!;
          scroll.scrollTop = 490;
          fireEvent.scroll(scroll);

          scrollHeight = finalHeight;
          view.rerender(
            readerElement({
              context: makeContext({
                items: [...first.items, makeMessage(3, "assistant", "Third")],
              }),
              onReadingPositionChange,
            }),
          );

          scrollToSpy.mockClear();
          scrollHeight = finalHeight + 200;
          act(() => {
            resizeCallback?.([], {} as ResizeObserver);
          });
          view.unmount();
        };

        // Long final page pushes the end below the viewport: stay unfollowed.
        paginateLastPage(2000);
        expect(scrollToSpy).not.toHaveBeenCalled();
        expect(saved).not.toEqual({ mode: "bottom" });

        // Short final page keeps the viewport near the end: resume following.
        paginateLastPage(1020);
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 1220, behavior: "instant" });
        expect(saved).toEqual({ mode: "bottom" });
      },
    );
  });
});
