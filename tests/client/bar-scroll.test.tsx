import { fireEvent, render, screen, within } from "@testing-library/react";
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
  const scroll = render(<div className="message-scroll" />).container
    .firstElementChild as HTMLElement;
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

  it("scrolls to bottom when clicking the adaptive button in .interaction-toolbar", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
    const { container, scrollTo } = renderInteractionInScrollRegion({
      supported: true,
      state: "connected",
      activity: "working",
      attachCommand: null,
      supersededBySessionId: null,
    });

    const toolbar = container.querySelector<HTMLElement>(".interaction-toolbar")!;
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    fireEvent.click(container.querySelector(".terminal-activity")!);
    fireEvent.click(toolbar);
    expect(scrollTo).not.toHaveBeenCalled();

    fireEvent.click(within(toolbar).getByRole("button", { name: "Scroll to bottom" }));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 3_000, behavior: "smooth" });
  });

  it("scrolls to bottom when clicking the adaptive button in .interaction-recovery-bar", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
    const { container, scrollTo } = renderInteractionInScrollRegion({
      supported: true,
      state: "unbound",
      activity: null,
      attachCommand: null,
      supersededBySessionId: null,
    });

    const recoveryBar = container.querySelector<HTMLElement>(".interaction-recovery-bar")!;
    fireEvent.click(container.querySelector(".interaction-status")!);
    fireEvent.click(container.querySelector(".resume-reason")!);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    fireEvent.click(recoveryBar);
    expect(scrollTo).not.toHaveBeenCalled();

    fireEvent.click(within(recoveryBar).getByRole("button", { name: "Scroll to bottom" }));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 3_000, behavior: "smooth" });
  });
});
