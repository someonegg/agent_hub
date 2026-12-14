import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InteractionResponse } from "../../src/shared/api-contract";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";
import {
  getFarthestScrollEdge,
  scrollToEdge,
  scrollToFarthestEdge,
} from "../../src/client/components/scroll-position";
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
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(scroll, "clientHeight", { configurable: true, value: clientHeight });
  scroll.scrollTop = scrollTop;
  scroll.scrollTo = scrollTo;
  return { scroll, scrollTo };
}

function renderInteractionInScrollRegion(
  interaction: InteractionResponse,
  metrics?: { scrollHeight?: number; clientHeight?: number; scrollTop?: number },
) {
  const { scroll, scrollTo } = createScrollContainer(metrics);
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
  return { container, scroll, scrollTo };
}

describe("bar scroll edge button", () => {
  it("resolves and scrolls to the farthest edge while respecting prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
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
      const { scroll, scrollTo } = createScrollContainer({ scrollHeight, scrollTop });

      expect(getFarthestScrollEdge(scroll)).toBe(expectedEdge);
      expect(scrollToFarthestEdge(scroll)).toBe(expectedEdge);
      if (expectedEdge === null) {
        expect(scrollTo).not.toHaveBeenCalled();
      } else {
        expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
          top: expectedEdge === "top" ? 0 : scrollHeight,
          behavior: "smooth",
        });
      }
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

  it("scrolls to the farthest edge from the single button in the connected toolbar and recovery bar", () => {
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

        const button = controls.getByRole("button", { name: "Scroll to bottom" });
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

    const { container, scroll, scrollTo } = renderInteractionInScrollRegion(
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
      Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: scrollHeight });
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
