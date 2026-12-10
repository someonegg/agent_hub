import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InteractionResponse } from "../../src/shared/api-contract";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";
import { scrollToEdge } from "../../src/client/components/scroll-position";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";

// @vitest-environment jsdom

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderInteractionInScrollRegion(interaction: InteractionResponse) {
  const scrollTo = vi.fn();
  const scroll = document.createElement("div");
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
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 3_000 });
  scroll.scrollTo = scrollTo;
  return { container, scrollTo };
}

describe("bar scroll edge buttons", () => {
  it("scrollToEdge respects prefers-reduced-motion", () => {
    for (const [matches, behavior] of [
      [false, "smooth"],
      [true, "auto"],
    ] as const) {
      const scroll = document.createElement("div");
      const scrollTo = vi.fn();
      Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 3_000 });
      scroll.scrollTo = scrollTo;
      vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches }));

      scrollToEdge(scroll, "top");
      scrollToEdge(scroll, "bottom");

      expect(scrollTo.mock.calls).toEqual([[{ top: 0, behavior }], [{ top: 3_000, behavior }]]);
      vi.unstubAllGlobals();
    }
  });

  it("scrolls only from the edge buttons in the connected toolbar and recovery bar", () => {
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
        const { container, scrollTo } = renderInteractionInScrollRegion({
          supported: true,
          state,
          activity,
          attachCommand: null,
          supersededBySessionId: null,
        });
        const bar = container.querySelector<HTMLElement>(selector)!;
        const controls = within(bar);
        fireEvent.click(controls.getByRole("button", { name: label }));
        fireEvent.click(controls.getByText(status));
        fireEvent.click(bar);
        expect(scrollTo).not.toHaveBeenCalled();

        for (const [name, top] of [
          ["Scroll to bottom", 3_000],
          ["Scroll to top", 0],
        ] as const) {
          fireEvent.click(controls.getByRole("button", { name }));
          expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top, behavior: "smooth" });
          scrollTo.mockClear();
        }
      } finally {
        cleanup();
      }
    }
  });
});
