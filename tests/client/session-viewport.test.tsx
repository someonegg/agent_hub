// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionReader } from "../../src/client/components/SessionReader";
import { firstPage } from "./session.fixtures";

vi.mock("../../src/client/components/SessionInteraction", () => ({
  SessionInteraction: () => null,
}));

function renderReader(inHub = true) {
  const reader = (
    <SessionReader
      context={firstPage}
      readerLoading={false}
      readerBusy={false}
      onLoadMore={vi.fn()}
    />
  );
  return render(inHub ? <div className="hub">{reader}</div> : reader);
}

describe("session visual viewport", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([true, false])(
    "follows keyboard resize and subsequent iOS panning, inHub=%s",
    (inHub) => {
      const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
      vi.stubGlobal("visualViewport", viewport);
      const view = renderReader(inHub);
      const host = view.container.querySelector<HTMLElement>(inHub ? ".hub" : ".session-layout")!;
      expect(host.style.getPropertyValue("--session-viewport-height")).toBe("800px");
      act(() => {
        viewport.height = 360;
        viewport.dispatchEvent(new Event("resize"));
      });
      expect(host.style.getPropertyValue("--session-viewport-height")).toBe("360px");
      act(() => {
        viewport.offsetTop = 240;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(host.style.getPropertyValue("--session-viewport-top")).toBe("240px");
      expect(host.style.getPropertyValue("--session-viewport-height")).toBe("360px");
      act(() => {
        viewport.height = 800;
        viewport.offsetTop = 0;
        viewport.dispatchEvent(new Event("resize"));
      });
      expect(host.style.getPropertyValue("--session-viewport-height")).toBe("800px");
      expect(host.style.getPropertyValue("--session-viewport-top")).toBe("0px");
      view.unmount();
      act(() => {
        viewport.offsetTop = 150;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(host.style.getPropertyValue("--session-viewport-top")).toBe("");
      expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");
    },
  );

  it("re-syncs viewport height after delayed iOS keyboard dismissal on focusout", () => {
    vi.useFakeTimers();
    const viewport = Object.assign(new EventTarget(), { height: 460, offsetTop: 120 });
    vi.stubGlobal("visualViewport", viewport);
    const view = renderReader(true);
    const host = view.container.querySelector<HTMLElement>(".hub")!;
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("460px");
    expect(host.style.getPropertyValue("--session-viewport-top")).toBe("120px");

    document.dispatchEvent(new Event("focusout"));
    vi.advanceTimersByTime(150);
    // Keyboard finishes animating shut without firing visualViewport.resize.
    viewport.height = 800;
    viewport.offsetTop = 0;
    vi.advanceTimersByTime(200);
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("800px");
    expect(host.style.getPropertyValue("--session-viewport-top")).toBe("0px");

    // Unmounting clears pending settle timers so removed properties stay unset.
    document.dispatchEvent(new Event("focusout"));
    view.unmount();
    viewport.height = 500;
    vi.advanceTimersByTime(400);
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");
    expect(host.style.getPropertyValue("--session-viewport-top")).toBe("");
  });

  it("re-syncs viewport height when returning to the app or resizing the window", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const viewport = Object.assign(new EventTarget(), { height: 480, offsetTop: 0 });
    vi.stubGlobal("visualViewport", viewport);
    const view = renderReader(true);
    const host = view.container.querySelector<HTMLElement>(".hub")!;
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("480px");

    viewport.height = 844;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("844px");

    viewport.height = 600;
    window.dispatchEvent(new Event("resize"));
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("600px");

    viewport.height = 844;
    window.dispatchEvent(new Event("pageshow"));
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("844px");
    view.unmount();
  });
});
