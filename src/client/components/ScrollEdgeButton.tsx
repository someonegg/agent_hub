import { useEffect, useRef, useState } from "react";

import { t } from "../i18n";
import {
  createScrollEdgeTracker,
  getFarthestScrollEdge,
  SCROLL_ADJUSTED,
  type ScrollEdge,
  scrollToEdge,
} from "./scroll-position";

export function ScrollEdgeButton({ scrollTarget }: { scrollTarget?: HTMLElement | null }) {
  const [edge, setEdge] = useState<ScrollEdge | null>(() => getFarthestScrollEdge(scrollTarget));
  const tracker = useRef<ReturnType<typeof createScrollEdgeTracker> | null>(null);
  const syncEdge = () => setEdge(tracker.current?.() ?? null);

  useEffect(() => {
    if (!scrollTarget) {
      setEdge(null);
      return;
    }
    const sample = createScrollEdgeTracker(scrollTarget);
    tracker.current = sample;
    const onAdjustment = (event: Event) => {
      if (event instanceof CustomEvent) setEdge(sample(event.detail));
    };
    syncEdge();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncEdge);
    observer?.observe(scrollTarget);
    if (scrollTarget.firstElementChild) observer?.observe(scrollTarget.firstElementChild);
    scrollTarget.addEventListener("scroll", syncEdge, { passive: true });
    scrollTarget.addEventListener(SCROLL_ADJUSTED, onAdjustment);
    return () => {
      tracker.current = null;
      observer?.disconnect();
      scrollTarget.removeEventListener("scroll", syncEdge);
      scrollTarget.removeEventListener(SCROLL_ADJUSTED, onAdjustment);
    };
  }, [scrollTarget]);

  if (!edge) {
    return <span className="scroll-edge-spacer" aria-hidden="true" />;
  }

  const label = edge === "bottom" ? t("scrollToBottom") : t("scrollToTop");

  return (
    <button
      type="button"
      className="scroll-edge-button"
      aria-label={label}
      title={label}
      onPointerEnter={syncEdge}
      onFocus={syncEdge}
      onClick={() => {
        scrollToEdge(scrollTarget, edge);
        syncEdge();
      }}
    >
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7"
          transform={edge === "bottom" ? "rotate(180 8 8)" : undefined}
        />
      </svg>
    </button>
  );
}
