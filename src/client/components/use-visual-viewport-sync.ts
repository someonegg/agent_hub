import { type RefObject, useEffect } from "react";

const KEYBOARD_HEIGHT_DELTA_PX = 120;
const VIEWPORT_EPSILON_PX = 1;
const SCALE_EPSILON = 0.01;

function setOrRemoveProperty(
  host: HTMLElement,
  property: string,
  next: string,
  prev: string,
): string {
  if (next === prev) return prev;
  if (next) host.style.setProperty(property, next);
  else host.style.removeProperty(property);
  return next;
}

export function useVisualViewportSync(reader: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const host =
      reader.current?.closest<HTMLElement>(".hub-with-header") ??
      reader.current?.closest<HTMLElement>(".hub") ??
      reader.current?.closest<HTMLElement>(".session-layout");
    if (!viewport || !host) return;
    // Let CSS 100dvh handle normal browsing and mobile browser toolbar collapse/expand.
    // Only override with visualViewport pixels when a virtual keyboard, viewport pan,
    // or pinch-zoom is active, and settle after dismissal/resume in case WebKit skips
    // the final visualViewport resize.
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
      const top = viewport.offsetTop;
      const isPanned = top > VIEWPORT_EPSILON_PX;
      const scale = typeof viewport.scale === "number" ? viewport.scale : 1;
      const layoutHeight = window.innerHeight || document.documentElement.clientHeight;
      const heightDelta = layoutHeight > 0 ? layoutHeight - viewport.height : 0;
      const shouldOverride =
        isPanned || Math.abs(scale - 1) > SCALE_EPSILON || heightDelta > KEYBOARD_HEIGHT_DELTA_PX;
      const nextHeight = shouldOverride ? `${viewport.height}px` : "";
      const nextTop = isPanned ? `${top}px` : "";
      lastHeight = setOrRemoveProperty(host, "--session-viewport-height", nextHeight, lastHeight);
      lastTop = setOrRemoveProperty(host, "--session-viewport-top", nextTop, lastTop);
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
