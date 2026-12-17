import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InteractionResponse } from "../../src/shared/api-contract";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";
import {
  createScrollEdgeTracker,
  getFarthestScrollEdge,
  restoreReadingPosition,
  scrollToEdge,
  setScrollTopInstant,
} from "../../src/client/components/scroll-position";
import { ScrollEdgeButton } from "../../src/client/components/ScrollEdgeButton";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";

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

function renderInteractionInScrollRegion(
  interaction: InteractionResponse,
  metrics?: { scrollHeight?: number; clientHeight?: number; scrollTop?: number },
) {
  const { scroll, scrollTo, size } = createScrollContainer(metrics);
  const { container } = render(
    <SessionDraftProvider>
      <InteractionRegion
        messageScroll={scroll}
        sessionId="session-1"
        interaction={interaction}
        actionsDisabled={false}
        error={null}
        onDismissError={vi.fn()}
        onExpandPreview={vi.fn()}
        onSendMessage={vi.fn().mockResolvedValue(undefined)}
        onSendKeys={vi.fn().mockResolvedValue(undefined)}
        preview={null}
        previewBusy={false}
        previewStopped={false}
        onRetryPreview={vi.fn()}
        previewError={null}
        previewExpanded={false}
        onTogglePreview={vi.fn()}
        recoveryActions={<button type="button">Resume</button>}
      />
    </SessionDraftProvider>,
  );
  return { container, scroll, scrollTo, size };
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

  it("clicks the displayed direction across the midpoint in the connected toolbar and recovery bar", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
    for (const { state, activity, selector, label, status } of [
      {
        state: "connected",
        activity: "working",
        selector: ".interaction-toolbar",
        label: "Terminal",
        status: "Working",
      },
      {
        state: "unbound",
        activity: null,
        selector: ".interaction-recovery-bar",
        label: "Resume",
        status: "Unbound",
      },
    ] as const) {
      try {
        const { container, scroll, scrollTo } = renderInteractionInScrollRegion({
          supported: true,
          state,
          activity,
          attachCommand: null,
          supersededBySessionId: null,
        });
        const bar = container.querySelector<HTMLElement>(selector)!;
        const controls = within(bar);
        expect(bar.querySelectorAll(".scroll-edge-button")).toHaveLength(1);

        fireEvent.click(controls.getByRole("button", { name: label }));
        fireEvent.click(controls.getByText(status));
        fireEvent.click(bar);
        expect(scrollTo).not.toHaveBeenCalled();

        scroll.scrollTop = 1800;
        fireEvent.scroll(scroll);
        const button = controls.getByRole("button", { name: "Scroll to bottom" });
        fireEvent.pointerEnter(button);
        fireEvent.focus(button);
        fireEvent.click(button);
        expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 3_000, behavior: "smooth" });
        scrollTo.mockClear();

        scroll.scrollTop = 2_400;
        fireEvent.scroll(scroll);
        fireEvent.click(controls.getByRole("button", { name: "Scroll to top" }));
        expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "smooth" });
      } finally {
        cleanup();
      }
    }
  });

  it("renders a non-interactive spacer below the threshold and syncs on ResizeObserver updates", () => {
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

    const { container, scroll, scrollTo, size } = renderInteractionInScrollRegion(
      {
        supported: true,
        state: "connected",
        activity: "idle",
        attachCommand: null,
        supersededBySessionId: null,
      },
      { scrollHeight: 680, clientHeight: 600, scrollTop: 0 },
    );
    const bar = container.querySelector<HTMLElement>(".interaction-toolbar")!;
    expect(observed).toContain(scroll);
    expect(bar.querySelector(".scroll-edge-button")).toBeNull();
    expect(bar.querySelector(".scroll-edge-spacer")).toHaveAttribute("aria-hidden", "true");

    const resizeTo = (scrollHeight: number) => {
      size.scrollHeight = scrollHeight;
      act(() => {
        for (const callback of callbacks) callback([], {} as ResizeObserver);
      });
    };

    resizeTo(2_000);

    const button = within(bar).getByRole("button", { name: "Scroll to bottom" });
    expect(bar.querySelector(".scroll-edge-spacer")).toBeNull();
    fireEvent.click(button);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 2_000, behavior: "smooth" });

    resizeTo(650);

    expect(bar.querySelector(".scroll-edge-button")).toBeNull();
    expect(bar.querySelector(".scroll-edge-spacer")).toHaveAttribute("aria-hidden", "true");
  });
});
