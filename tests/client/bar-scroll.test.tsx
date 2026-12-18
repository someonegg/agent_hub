import { act, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionMessagesResponse } from "../../src/shared/api-contract";
import type { TimelineItem } from "../../src/shared/domain";

import {
  createScrollEdgeTracker,
  getFarthestScrollEdge,
  restoreReadingPosition,
  scrollToEdge,
  setScrollTopInstant,
} from "../../src/client/components/scroll-position";
import { ScrollEdgeButton } from "../../src/client/components/ScrollEdgeButton";
import {
  buildSessionTurns,
  findTurnIndexByOrdinal,
} from "../../src/client/components/session-turns";
import { SessionReader } from "../../src/client/components/SessionReader";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";
import { baseSession, UPDATE_REVISION } from "./session.fixtures";

// @vitest-environment jsdom

afterEach(() => {
  vi.unstubAllGlobals();
});

function createScrollContainer({
  scrollHeight = 3_000,
  clientHeight = 600,
  scrollTop = 0,
}: {
  scrollHeight?: number;
  clientHeight?: number;
  scrollTop?: number;
} = {}) {
  const scrollTo = vi.fn();
  const scroll = document.createElement("div");
  const size = { scrollHeight, clientHeight };
  Object.defineProperties(scroll, {
    scrollHeight: { get: () => size.scrollHeight },
    clientHeight: { get: () => size.clientHeight },
  });
  scroll.scrollTop = scrollTop;
  scroll.scrollTo = scrollTo;
  return { scroll, scrollTo, size };
}

describe("bar scroll edge button", () => {
  it("starts at the farthest edge and scrolls while respecting prefers-reduced-motion", () => {
    for (const [scrollHeight, scrollTop, expectedEdge] of [
      [600, 0, null],
      [400, 0, null],
      [695, 0, null],
      [696, 0, "bottom"],
      [3_000, 0, "bottom"],
      [3_000, 1_199, "bottom"],
      [3_000, 1_200, "top"],
      [3_000, 2_400, "top"],
    ] as const) {
      const { scroll } = createScrollContainer({ scrollHeight, scrollTop });

      expect(getFarthestScrollEdge(scroll)).toBe(expectedEdge);
    }

    for (const [matches, behavior] of [
      [false, "smooth"],
      [true, "auto"],
    ] as const) {
      const { scroll, scrollTo } = createScrollContainer();
      vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches }));

      scrollToEdge(scroll, "top");
      scrollToEdge(scroll, "bottom");

      expect(scrollTo.mock.calls).toEqual([[{ top: 0, behavior }], [{ top: 3_000, behavior }]]);
    }
  });

  it("ignores small reversals except when leaving an edge", () => {
    const { scroll } = createScrollContainer({ scrollTop: 800 });
    const sample = createScrollEdgeTracker(scroll);
    for (const [top, expected] of [
      // Cross the midpoint, then reverse by 24px from the highest scrollTop.
      [1600, "bottom"],
      [1580, "bottom"],
      [1596, "bottom"],
      [1576, "top"],
      [700, "top"],
      [723, "top"],
      [724, "bottom"],
      // Enter the 24px boundary, overscroll, then leave by less than 24px.
      [2375, "bottom"],
      [2376, "top"],
      [2410, "top"],
      [2375, "top"],
      [25, "top"],
      [24, "bottom"],
      [-10, "bottom"],
      [25, "bottom"],
    ] as const) {
      scroll.scrollTop = top;
      expect(sample(), String(top)).toBe(expected);
    }
  });

  it("keeps the downward target after temporary bottom clamping in either resize observer order", () => {
    for (const buttonFirst of [false, true]) {
      const { scroll, size } = createScrollContainer({ scrollTop: 1800 });
      const sample = createScrollEdgeTracker(scroll);
      scroll.scrollTop = 2300;
      expect(sample()).toBe("bottom");

      // Expanding the viewport clamps the old position before the reader restores its 100px gap.
      size.clientHeight = 800;
      scroll.scrollTop = 2200;
      if (buttonFirst) expect(sample()).toBe("top");
      scroll.scrollTop = 2100;
      expect(sample("resize"), `buttonFirst=${buttonFirst}`).toBe("bottom");
      expect(sample()).toBe("bottom");
      scroll.scrollTop = 2076;
      expect(sample()).toBe("top");
    }
  });

  it("preserves direction through content and viewport compensation and resets on restore", () => {
    const { scroll, scrollTo, size } = createScrollContainer({ scrollTop: 1800 });
    scrollTo.mockImplementation(({ top }) => {
      scroll.scrollTop = top;
    });
    const { getByRole } = render(<ScrollEdgeButton scrollTarget={scroll} />);
    const button = getByRole("button", { name: "Scroll to top" });
    for (const [scrollHeight, clientHeight, top] of [
      [3000, 600, 800],
      [3500, 600, 1300],
      [3500, 400, 1500],
    ] as const) {
      Object.assign(size, { scrollHeight, clientHeight });
      scroll.scrollTop = top;
      fireEvent.scroll(scroll);
      expect(button).toHaveAttribute("aria-label", "Scroll to top");
    }
    size.clientHeight = 360;
    fireEvent.pointerEnter(button);
    act(() => setScrollTopInstant(scroll, 1540, "resize"));
    fireEvent.scroll(scroll);
    expect(button).toHaveAttribute("aria-label", "Scroll to top");
    act(() => {
      restoreReadingPosition(scroll, { mode: "offset", scrollTop: 400 }, false);
    });
    fireEvent.scroll(scroll);
    expect(button).toHaveAttribute("aria-label", "Scroll to bottom");
  });

  it("clicks the displayed direction across the midpoint and syncs visibility on ResizeObserver updates", () => {
    const callbacks: ResizeObserverCallback[] = [];
    const observed: Element[] = [];
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback);
      }
      observe(target: Element) {
        observed.push(target);
      }
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));

    const { scroll, scrollTo, size } = createScrollContainer({
      scrollHeight: 680,
      clientHeight: 600,
      scrollTop: 0,
    });
    const { container } = render(<ScrollEdgeButton scrollTarget={scroll} />);
    expect(observed).toContain(scroll);
    expect(container.firstChild).toBeNull();

    const resizeTo = (scrollHeight: number) => {
      size.scrollHeight = scrollHeight;
      act(() => {
        for (const callback of callbacks) callback([], {} as ResizeObserver);
      });
    };

    resizeTo(3_000);

    const nav = within(container);
    scroll.scrollTop = 1_800;
    fireEvent.scroll(scroll);
    const bottomButton = nav.getByRole("button", { name: "Scroll to bottom" });
    fireEvent.pointerEnter(bottomButton);
    fireEvent.focus(bottomButton);
    fireEvent.click(bottomButton);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 3_000, behavior: "smooth" });
    scrollTo.mockClear();

    scroll.scrollTop = 2_400;
    fireEvent.scroll(scroll);
    fireEvent.click(nav.getByRole("button", { name: "Scroll to top" }));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "smooth" });

    resizeTo(650);
    expect(container.firstChild).toBeNull();
  });
});

function mockRect(top: number, height: number): DOMRect {
  return new DOMRect(0, top, 400, height);
}

function makeMessage(
  ordinal: number,
  role: "user" | "assistant",
  markdown: string,
  timestamp: string | null = "2026-04-01T10:00:00.000Z",
): TimelineItem {
  return {
    kind: "message",
    id: `m-${ordinal}`,
    ordinal,
    timestamp,
    role,
    phase: role === "assistant" ? "response" : null,
    itemType: null,
    markdown,
  };
}

function makeThreeTurns() {
  return buildSessionTurns(
    [
      makeMessage(1, "user", "Turn 1"),
      makeMessage(2, "assistant", "Reply 1"),
      makeMessage(3, "user", "Turn 2"),
      makeMessage(4, "assistant", "Reply 2"),
      makeMessage(5, "user", "Turn 3"),
      makeMessage(6, "assistant", "Reply 3"),
    ],
    "session-three",
  );
}

describe("session turn indexing and navigation", () => {
  it("groups consecutive user messages into one turn and ignores assistant and user_input items", () => {
    const sessionId = "session-turns-1";
    const uploadLine = `1. /tmp/${sessionId}/11111111-1111-4111-8111-111111111111.png (upload: "screen.png", image/png)`;
    const items: TimelineItem[] = [
      makeMessage(1, "assistant", "Leading assistant intro"),
      makeMessage(2, "user", "## First prompt\nwith `__init__` and `2 * 3` and **bold** _item_"),
      makeMessage(3, "user", "Follow-up detail in same turn"),
      {
        kind: "user_input",
        id: "ui-4",
        ordinal: 4,
        timestamp: "2026-04-01T10:01:00.000Z",
        callId: "call-1",
        stage: "request",
        questions: [],
      },
      makeMessage(5, "assistant", "Reply one"),
      makeMessage(6, "user", uploadLine),
      makeMessage(7, "user", "Check ~/config.json, *.ts, scroll_position, *em*, and ~~old~~"),
      makeMessage(8, "assistant", "Reply two"),
      makeMessage(9, "user", uploadLine),
      makeMessage(10, "assistant", "Reply three"),
      makeMessage(11, "user", `${"a".repeat(78)}😀tail`),
    ];

    const turns = buildSessionTurns(items, sessionId);
    expect(turns).toHaveLength(4);
    expect(turns[0]).toMatchObject({
      index: 0,
      number: 1,
      anchorId: "m-2",
      startOrdinal: 2,
      summary: "First prompt with __init__ and 2 * 3 and bold item",
      messageCount: 2,
    });
    expect(turns[1]).toMatchObject({
      index: 1,
      number: 2,
      anchorId: "m-6",
      startOrdinal: 6,
      summary: "Check ~/config.json, *.ts, scroll_position, em, and old",
      messageCount: 2,
    });
    expect(turns[2]).toMatchObject({
      index: 2,
      number: 3,
      anchorId: "m-9",
      startOrdinal: 9,
      summary: "[screen.png]",
      messageCount: 1,
    });
    expect(turns[3]).toMatchObject({
      index: 3,
      number: 4,
      anchorId: "m-11",
      startOrdinal: 11,
      summary: `${"a".repeat(78)}…`,
      messageCount: 1,
    });

    for (const [ordinal, expected] of [
      [1, 0],
      [2, 0],
      [5, 0],
      [6, 1],
      [8, 1],
      [9, 2],
      [11, 3],
      [99, 3],
    ] as const) {
      expect(findTurnIndexByOrdinal(turns, ordinal), String(ordinal)).toBe(expected);
    }
  });

  it("jumps to turns by click and keyboard, preserves focus across streaming updates, renders day dividers, and closes on outside click", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));
    const { scroll, scrollTo } = createScrollContainer({ scrollHeight: 4_000, clientHeight: 600 });
    const items: TimelineItem[] = [];
    for (let i = 1; i <= 14; i++) {
      const userOrdinal = i * 2 - 1;
      const day = i <= 7 ? "2026-04-01T10:00:00.000Z" : "2026-04-02T10:00:00.000Z";
      const item = makeMessage(userOrdinal, "user", `Prompt number ${i} topic-${i}`, day);
      items.push(item);
      items.push(makeMessage(i * 2, "assistant", `Answer ${i}`, day));

      const el = document.createElement("div");
      el.dataset.itemId = item.id;
      el.dataset.itemOrdinal = String(item.ordinal);
      el.getBoundingClientRect = () => mockRect((i - 1) * 200, 200);
      scroll.appendChild(el);
    }
    scroll.getBoundingClientRect = () => mockRect(0, 600);

    const turns = buildSessionTurns(items, "session-long");
    const { getByRole, queryByRole, rerender } = render(
      <ScrollEdgeButton scrollTarget={scroll} turns={turns} hasMore />,
    );

    const trigger = getByRole("button", { name: "Jump to turn (1 of 14+)" });
    expect(trigger.textContent).toBe("");
    expect(trigger).toHaveAttribute("title", "Jump to turn (1 of 14+)");
    fireEvent.click(trigger);

    const dialog = getByRole("dialog", { name: "Turn navigation" });
    expect(dialog.getAttribute("aria-modal")).toBeNull();
    expect(document.querySelector(".turn-picker-backdrop")).toBeNull();
    const listbox = within(dialog).getByRole("listbox", { name: "Conversation turns" });
    expect(within(dialog).getByText("Loaded 14 turns; scroll down to load more…")).toBeTruthy();
    expect(listbox.querySelector(".turn-picker-more")).toBeNull();
    expect(dialog.querySelectorAll(".turn-picker-day-divider")).toHaveLength(2);
    expect(
      Array.from(listbox.children).every(
        (child) =>
          child.getAttribute("role") === "option" || child.getAttribute("role") === "presentation",
      ),
    ).toBe(true);

    fireEvent.click(within(dialog).getByRole("option", { name: /#12/ }));

    expect(scrollTo).toHaveBeenCalledWith({ top: 11 * 200 - 16, behavior: "auto" });
    expect(queryByRole("dialog")).toBeNull();

    // Re-open (still pinned to #12), move highlight with ArrowDown to #13, append a new turn, and confirm highlight stays on #13
    scrollTo.mockClear();
    fireEvent.click(trigger);
    const reopened = getByRole("dialog", { name: "Turn navigation" });
    fireEvent.keyDown(reopened, { key: "ArrowDown" });
    const moreTurns = buildSessionTurns(
      [...items, makeMessage(29, "user", "Streaming turn 15", "2026-04-02T11:00:00.000Z")],
      "session-long",
    );
    rerender(<ScrollEdgeButton scrollTarget={scroll} turns={moreTurns} hasMore />);
    const option13 = within(reopened).getByRole("option", { name: /#13/ });
    expect(option13).toHaveClass("focused");
    expect(option13).toHaveFocus();
    expect(option13.tabIndex).toBe(0);
    expect(within(reopened).getByRole("option", { name: /#12/ }).tabIndex).toBe(-1);
    fireEvent.keyDown(reopened, { key: "Enter" });
    expect(scrollTo).toHaveBeenCalledWith({ top: 12 * 200 - 16, behavior: "auto" });
    expect(queryByRole("dialog")).toBeNull();
    expect(scroll.querySelector('[data-item-id="m-25"]')).toHaveClass("turn-jump-highlight");

    // Selecting a turn whose DOM anchor is missing closes the picker without changing current turn
    scrollTo.mockClear();
    fireEvent.click(trigger);
    fireEvent.click(
      within(getByRole("dialog", { name: "Turn navigation" })).getByRole("option", { name: /#15/ }),
    );
    expect(scrollTo).not.toHaveBeenCalled();
    expect(queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveAttribute("title", "Jump to turn (13 of 15+)");

    // Re-open and close with Tab (restores focus), global Escape (restores focus), and outside pointerdown
    fireEvent.click(trigger);
    fireEvent.keyDown(getByRole("dialog", { name: "Turn navigation" }), { key: "Tab" });
    expect(queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(getByRole("dialog", { name: "Turn navigation" })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(queryByRole("dialog")).toBeNull();
  });

  it("dismisses the mobile picker on backdrop click and drops modal semantics on desktop resize", () => {
    const { scroll } = createScrollContainer();
    const turns = makeThreeTurns();
    const mediaListeners = new Set<() => void>();
    let mobileMatches = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) =>
        query.includes("768")
          ? {
              get matches() {
                return mobileMatches;
              },
              addEventListener: (_type: string, listener: () => void) => {
                mediaListeners.add(listener);
              },
              removeEventListener: (_type: string, listener: () => void) => {
                mediaListeners.delete(listener);
              },
            }
          : { matches: true },
      ),
    );
    const { getByRole, queryByRole } = render(
      <ScrollEdgeButton scrollTarget={scroll} turns={turns} hasMore />,
    );
    expect(mediaListeners.size).toBe(0);
    const mobileTrigger = getByRole("button", { name: /Jump to turn/ });
    fireEvent.click(mobileTrigger);
    expect(mediaListeners.size).toBe(1);
    const mobileDialog = getByRole("dialog", { name: "Turn navigation" });
    expect(mobileDialog).toHaveAttribute("aria-modal", "true");
    const backdrop = document.querySelector<HTMLElement>(".turn-picker-backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.pointerDown(backdrop!);
    expect(getByRole("dialog", { name: "Turn navigation" })).toBeTruthy();
    fireEvent.click(backdrop!);
    expect(queryByRole("dialog", { name: "Turn navigation" })).toBeNull();
    expect(mediaListeners.size).toBe(0);

    // Resizing from mobile to desktop while open removes modal semantics and backdrop
    fireEvent.click(mobileTrigger);
    expect(document.querySelector(".turn-picker-backdrop")).not.toBeNull();
    mobileMatches = false;
    act(() => {
      for (const listener of mediaListeners) listener();
    });
    const desktopDialog = getByRole("dialog", { name: "Turn navigation" });
    expect(desktopDialog.getAttribute("aria-modal")).toBeNull();
    expect(document.querySelector(".turn-picker-backdrop")).toBeNull();
    fireEvent.click(mobileTrigger);
    expect(queryByRole("dialog", { name: "Turn navigation" })).toBeNull();
    expect(mediaListeners.size).toBe(0);
  });

  it("reports the last turn when scrolled to bottom and preserves manual selection until user scrolls", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const { scroll } = createScrollContainer({
      scrollHeight: 1_000,
      clientHeight: 600,
      scrollTop: 400,
    });
    const items: TimelineItem[] = [];
    for (let i = 1; i <= 4; i++) {
      const item = makeMessage(i * 2 - 1, "user", `Turn ${i}`);
      items.push(item);
      items.push(makeMessage(i * 2, "assistant", `Reply ${i}`));
      const el = document.createElement("div");
      el.dataset.itemId = item.id;
      el.dataset.itemOrdinal = String(item.ordinal);
      // Last 3 turns all sit inside the final viewport while top visible item is turn #2
      const top = i === 1 ? -160 : (i - 2) * 150;
      el.getBoundingClientRect = () => mockRect(top, 140);
      scroll.appendChild(el);
    }
    scroll.getBoundingClientRect = () => mockRect(0, 600);

    const turns = buildSessionTurns(items, "session-bottom");
    const { getByRole, rerender } = render(
      <ScrollEdgeButton scrollTarget={scroll} turns={turns} hasMore />,
    );

    // At bottom while hasMore is true, keeps top-of-viewport turn (#2); once hasMore becomes false, snaps to #4
    expect(getByRole("button", { name: "Jump to turn (2 of 4+)" })).toBeTruthy();
    rerender(<ScrollEdgeButton scrollTarget={scroll} turns={turns} hasMore={false} />);
    expect(getByRole("button", { name: "Jump to turn (4 of 4)" })).toBeTruthy();

    const pinTurn3 = () => {
      fireEvent.click(getByRole("button", { name: /Jump to turn/ }));
      fireEvent.click(
        within(getByRole("dialog", { name: "Turn navigation" })).getByRole("option", {
          name: /#3/,
        }),
      );
      expect(getByRole("button", { name: "Jump to turn (3 of 4)" })).toBeTruthy();
    };

    // Manually select #3 inside the last screen; passive scroll and child clicks keep it pinned to #3
    pinTurn3();
    fireEvent.scroll(scroll);
    fireEvent.pointerDown(scroll.firstElementChild!);
    expect(getByRole("button", { name: "Jump to turn (3 of 4)" })).toBeTruthy();

    // Pointer down directly on scroll container (e.g. scrollbar drag) clears the pin
    fireEvent.pointerDown(scroll);
    expect(getByRole("button", { name: "Jump to turn (4 of 4)" })).toBeTruthy();

    // User wheel input clears the pin and restores viewport tracking
    pinTurn3();
    scroll.scrollTop = 100;
    fireEvent.wheel(scroll);
    fireEvent.scroll(scroll);
    expect(getByRole("button", { name: "Jump to turn (2 of 4)" })).toBeTruthy();

    // Keyboard scroll clears the pin
    pinTurn3();
    fireEvent.keyDown(scroll, { key: "PageDown" });
    expect(getByRole("button", { name: "Jump to turn (2 of 4)" })).toBeTruthy();

    // Programmatic scroll adjustment (e.g. send-message scrollToEnd) clears the pin
    pinTurn3();
    scroll.scrollTop = 400;
    act(() => setScrollTopInstant(scroll, 400, "restore"));
    expect(getByRole("button", { name: "Jump to turn (4 of 4)" })).toBeTruthy();
  });

  it("hides navigation when not scrollable, gates turn picker at 3 turns, and activates pill on scroll or open", () => {
    vi.useFakeTimers();
    try {
      const threeTurns = makeThreeTurns();
      const twoTurns = threeTurns.slice(0, 2);

      // Not scrollable: hidden even with 3 turns
      const { scroll: shortScroll } = createScrollContainer({
        scrollHeight: 650,
        clientHeight: 600,
      });
      const shortView = render(<ScrollEdgeButton scrollTarget={shortScroll} turns={threeTurns} />);
      expect(shortView.container.firstChild).toBeNull();
      shortView.unmount();

      // Scrollable with 2 turns: edge button only, no turn picker trigger
      const { scroll } = createScrollContainer({ scrollHeight: 2_000, clientHeight: 600 });
      const { container, rerender, getByRole, queryByRole } = render(
        <ScrollEdgeButton scrollTarget={scroll} turns={twoTurns} />,
      );
      expect(getByRole("button", { name: "Scroll to bottom" })).toBeTruthy();
      expect(queryByRole("button", { name: /Jump to turn/ })).toBeNull();

      // 3 turns: shows trigger; pill starts quiet, ignores programmatic scroll adjustments, activates on user scroll and settles back after idle
      rerender(<ScrollEdgeButton scrollTarget={scroll} turns={threeTurns} />);
      const pill = container.querySelector<HTMLElement>(".scroll-nav-pill")!;
      expect(pill).not.toHaveClass("active");

      scroll.scrollTop = 300;
      act(() => setScrollTopInstant(scroll, 300, "resize"));
      fireEvent.scroll(scroll);
      expect(pill).not.toHaveClass("active");

      scroll.scrollTop = 340;
      fireEvent.scroll(scroll);
      expect(pill).toHaveClass("active");
      act(() => {
        vi.advanceTimersByTime(1_200);
      });
      expect(pill).not.toHaveClass("active");

      // Opening picker keeps pill active until closed
      const trigger = getByRole("button", { name: "Jump to turn (1 of 3)" });
      fireEvent.click(trigger);
      expect(pill).toHaveClass("active");
      fireEvent.keyDown(getByRole("dialog", { name: "Turn navigation" }), { key: "Escape" });
      expect(pill).not.toHaveClass("active");
    } finally {
      vi.useRealTimers();
    }
  });

  it("floats turn navigation inside message-region below terminal preview and leaves archived dock empty", () => {
    const context: SessionMessagesResponse = {
      session: {
        ...baseSession,
        id: "archived-session-1",
        title: "Archived session",
        status: "archived",
        resume: { allowed: false, reason: "Archived" },
      },
      items: [
        makeMessage(1, "user", "First archived turn"),
        makeMessage(2, "assistant", "First reply"),
        makeMessage(3, "user", "Second archived turn"),
        makeMessage(4, "assistant", "Second reply"),
        makeMessage(5, "user", "Third archived turn"),
        makeMessage(6, "assistant", "Third reply"),
      ],
      total: 6,
      revision: UPDATE_REVISION,
      interaction: {
        supported: false,
        attachCommand: null,
      },
    };

    const { container } = render(
      <SessionDraftProvider>
        <SessionReader
          context={context}
          readerLoading={false}
          readerBusy={false}
          onLoadMore={vi.fn()}
        />
      </SessionDraftProvider>,
    );

    const dock = container.querySelector<HTMLElement>(".interaction-dock")!;
    expect(dock.childElementCount).toBe(0);

    const region = container.querySelector<HTMLElement>(".message-region")!;
    const navLayer = region.querySelector<HTMLElement>(".scroll-nav-layer")!;
    const previewLayer = region.querySelector<HTMLElement>(".terminal-preview-layer")!;
    expect(
      navLayer.compareDocumentPosition(previewLayer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Non-scrollable archived session hides navigation
    expect(navLayer.childElementCount).toBe(0);

    // Once scrollable, navigation appears with edge + turn picker buttons
    const messageScroll = region.querySelector<HTMLElement>(".message-scroll")!;
    Object.defineProperties(messageScroll, {
      scrollHeight: { value: 2_000, configurable: true },
      clientHeight: { value: 600, configurable: true },
    });
    fireEvent.scroll(messageScroll);

    const trigger = within(navLayer).getByRole("button", { name: "Jump to turn (1 of 3)" });
    fireEvent.click(trigger);
    const dialog = within(document.body).getByRole("dialog", { name: "Turn navigation" });
    expect(within(dialog).getAllByRole("option")).toHaveLength(3);
  });
});
