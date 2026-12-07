import { type RefObject, useEffect } from "react";

export function useVisualViewportSync(reader: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const host =
      reader.current?.closest<HTMLElement>(".hub-with-header") ??
      reader.current?.closest<HTMLElement>(".hub") ??
      reader.current?.closest<HTMLElement>(".session-layout");
    if (!viewport || !host) return;
    // iOS can pan the visual viewport after resizing it to reveal the focused input,
    // and standalone/WebKit can skip the final visualViewport resize after keyboard dismissal
    // or app resume. Keep the session shell aligned with the viewport across those transitions.
    let lastHeight = "";
    let lastTop = "";
    let settleFrame = 0;
    let settleTimers: number[] = [];
    const clearScheduled = () => {
      if (settleFrame) {
        cancelAnimationFrame(settleFrame);
        settleFrame = 0;
      }
      for (const timer of settleTimers) window.clearTimeout(timer);
      settleTimers = [];
    };
    const update = () => {
      const nextHeight = `${viewport.height}px`;
      const nextTop = `${Math.max(0, viewport.offsetTop)}px`;
      if (nextHeight !== lastHeight) {
        host.style.setProperty("--session-viewport-height", nextHeight);
        lastHeight = nextHeight;
      }
      if (nextTop !== lastTop) {
        host.style.setProperty("--session-viewport-top", nextTop);
        lastTop = nextTop;
      }
    };
    const scheduleSettle = () => {
      update();
      clearScheduled();
      settleFrame = requestAnimationFrame(() => {
        settleFrame = 0;
        update();
      });
      settleTimers = [150, 350].map((delay) => window.setTimeout(update, delay));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") scheduleSettle();
    };
    const listeners = [
      [viewport, "resize", update],
      [viewport, "scroll", update],
      [window, "resize", update],
      [window, "orientationchange", scheduleSettle],
      [window, "pageshow", scheduleSettle],
      [window, "focus", scheduleSettle],
      [document, "visibilitychange", onVisibilityChange],
      [document, "focusout", scheduleSettle],
    ] satisfies [EventTarget, string, EventListener][];
    update();
    for (const [target, event, listener] of listeners) {
      target.addEventListener(event, listener);
    }
    return () => {
      clearScheduled();
      for (const [target, event, listener] of listeners) {
        target.removeEventListener(event, listener);
      }
      host.style.removeProperty("--session-viewport-height");
      host.style.removeProperty("--session-viewport-top");
    };
  }, [reader]);
}
