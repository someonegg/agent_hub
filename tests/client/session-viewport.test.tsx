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

function expectViewportBounds(host: HTMLElement, height: string, top: string) {
  expect(host.style.getPropertyValue("--session-viewport-height")).toBe(height);
  expect(host.style.getPropertyValue("--session-viewport-top")).toBe(top);
}

describe("session visual viewport", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("defers to 100dvh during normal browsing and follows keyboard resize and iOS panning", () => {
    for (const inHub of [true, false]) {
      vi.stubGlobal("innerHeight", 800);
      const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
      vi.stubGlobal("visualViewport", viewport);
      const view = renderReader(inHub);
      const host = view.container.querySelector<HTMLElement>(inHub ? ".hub" : ".session-layout")!;

      // Normal browsing leaves viewport properties unset so CSS 100dvh tracks browser toolbars.
      expectViewportBounds(host, "", "");

      // Browser toolbar collapse can expand innerHeight before visualViewport catches up.
      act(() => {
        vi.stubGlobal("innerHeight", 866);
        window.dispatchEvent(new Event("resize"));
      });
      expectViewportBounds(host, "", "");

      // Virtual keyboard shrink and subsequent iOS panning override the shell bounds.
      act(() => {
        viewport.height = 360;
        viewport.dispatchEvent(new Event("resize"));
      });
      expectViewportBounds(host, "360px", "");

      act(() => {
        viewport.offsetTop = 240;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expectViewportBounds(host, "360px", "240px");

      // Closing the keyboard hands control back to CSS 100dvh.
      act(() => {
        viewport.height = 866;
        viewport.offsetTop = 0;
        viewport.dispatchEvent(new Event("resize"));
      });
      expectViewportBounds(host, "", "");

      view.unmount();
      act(() => {
        viewport.offsetTop = 150;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expectViewportBounds(host, "", "");
    }
  });

  it("ignores toolbar delta even while focused, and overrides for pinch-zoom", () => {
    vi.stubGlobal("innerHeight", 844);
    const viewport = Object.assign(new EventTarget(), { height: 778, offsetTop: 0, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    const view = renderReader(true);
    const host = view.container.querySelector<HTMLElement>(".hub")!;
    const input = document.createElement("textarea");
    document.body.appendChild(input);

    // Toolbar height deltas (e.g. 66px) stay on 100dvh even if an input retains focus
    // after keyboard dismissal.
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");

    act(() => {
      input.focus();
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");

    // Pinch-zoom activates syncing and releases once scale returns to 1.
    act(() => {
      viewport.scale = 1.08;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("778px");

    act(() => {
      viewport.scale = 1;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");

    input.remove();
    view.unmount();
  });

  it("re-syncs viewport height after delayed iOS keyboard dismissal on focusout", () => {
    vi.useFakeTimers();
    vi.stubGlobal("innerHeight", 800);
    const viewport = Object.assign(new EventTarget(), { height: 460, offsetTop: 120, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    const view = renderReader(true);
    const host = view.container.querySelector<HTMLElement>(".hub")!;
    expectViewportBounds(host, "460px", "120px");

    document.dispatchEvent(new Event("focusout"));
    vi.advanceTimersByTime(150);
    // Keyboard finishes animating shut without firing visualViewport.resize.
    viewport.height = 800;
    viewport.offsetTop = 0;
    vi.advanceTimersByTime(200);
    expectViewportBounds(host, "", "");

    // Unmounting clears pending settle timers so removed properties stay unset.
    document.dispatchEvent(new Event("focusout"));
    view.unmount();
    viewport.height = 500;
    vi.advanceTimersByTime(400);
    expectViewportBounds(host, "", "");
  });

  it("re-syncs viewport height when returning to the app or resizing the window", () => {
    vi.useFakeTimers();
    vi.stubGlobal("innerHeight", 844);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const viewport = Object.assign(new EventTarget(), { height: 480, offsetTop: 0, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    const view = renderReader(true);
    const host = view.container.querySelector<HTMLElement>(".hub")!;
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("480px");

    viewport.height = 844;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");

    viewport.height = 600;
    window.dispatchEvent(new Event("resize"));
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("600px");

    viewport.height = 844;
    window.dispatchEvent(new Event("pageshow"));
    expect(host.style.getPropertyValue("--session-viewport-height")).toBe("");
    view.unmount();
  });
});
