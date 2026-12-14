import { useCallback, useEffect, useState } from "react";

import { t } from "../i18n";
import { getFarthestScrollEdge, type ScrollEdge, scrollToFarthestEdge } from "./scroll-position";

export function ScrollEdgeButton({ scrollTarget }: { scrollTarget?: HTMLElement | null }) {
  const [edge, setEdge] = useState<ScrollEdge | null>(() => getFarthestScrollEdge(scrollTarget));
  const syncEdge = useCallback(() => {
    setEdge(getFarthestScrollEdge(scrollTarget));
  }, [scrollTarget]);

  useEffect(() => {
    syncEdge();
    if (!scrollTarget) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncEdge);
    observer?.observe(scrollTarget);
    if (scrollTarget.firstElementChild) observer?.observe(scrollTarget.firstElementChild);
    scrollTarget.addEventListener("scroll", syncEdge, { passive: true });
    return () => {
      observer?.disconnect();
      scrollTarget.removeEventListener("scroll", syncEdge);
    };
  }, [scrollTarget, syncEdge]);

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
        scrollToFarthestEdge(scrollTarget);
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
