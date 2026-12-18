import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

import {
  captureReadingPosition,
  isNearScrollEnd,
  type ReadingPosition,
  restoreReadingPosition,
  setScrollTopInstant,
} from "./scroll-position";

interface UseSessionScrollOptions {
  messageScroll: HTMLDivElement | null;
  reader: RefObject<HTMLDivElement | null>;
  sessionId: string;
  itemCount: number;
  hasMore: boolean;
  readerLoading: boolean;
  readingPosition: ReadingPosition | null;
  onReadingPositionChange?: (position: ReadingPosition) => void;
}

export function useSessionScroll({
  messageScroll,
  reader,
  sessionId,
  itemCount,
  hasMore,
  readerLoading,
  readingPosition,
  onReadingPositionChange,
}: UseSessionScrollOptions): void {
  const restoredSession = useRef<string | null>(null);
  const shouldSavePosition = useRef(false);
  const followRef = useRef(false);
  const onReadingPositionChangeRef = useRef(onReadingPositionChange);
  onReadingPositionChangeRef.current = onReadingPositionChange;
  const readingPositionRef = useRef(readingPosition);
  readingPositionRef.current = readingPosition;
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const hadMoreSession = useRef<string | null>(null);
  const scrollSaveFrame = useRef<number | null>(null);

  const cancelScrollSave = () => {
    if (scrollSaveFrame.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollSaveFrame.current);
      scrollSaveFrame.current = null;
    }
  };
  const readPosition = (element: HTMLDivElement, more: boolean): ReadingPosition =>
    followRef.current && !more ? { mode: "bottom" } : captureReadingPosition(element, more);

  // Restore once per mounted session before paint so the passive scroll/ResizeObserver
  // effect sees the restored follow state without flashing the top of the timeline.
  useLayoutEffect(() => {
    if (!messageScroll) return;
    if (restoredSession.current === sessionId) return;
    if (itemCount === 0 && readerLoading) return;
    const saved = readingPositionRef.current;
    if (saved) {
      const outcome = restoreReadingPosition(messageScroll, saved, hasMore);
      followRef.current =
        !hasMore &&
        (outcome === "bottom" || (outcome === "restored" && isNearScrollEnd(messageScroll)));
      shouldSavePosition.current = outcome !== "skipped";
    } else {
      followRef.current = !hasMore && isNearScrollEnd(messageScroll);
      shouldSavePosition.current = true;
    }
    restoredSession.current = sessionId;
  }, [messageScroll, sessionId, itemCount, hasMore, readerLoading]);

  // Persist the final position only on unmount/session change (not on item appends, where
  // scrollHeight can grow before ResizeObserver scrolls back to bottom).
  useLayoutEffect(() => {
    if (!messageScroll) return;
    const save = onReadingPositionChangeRef.current;
    return () => {
      cancelScrollSave();
      if (restoredSession.current === sessionId && shouldSavePosition.current) {
        save?.(readPosition(messageScroll, hasMoreRef.current));
      }
    };
  }, [messageScroll, sessionId]);

  useEffect(() => {
    if (!messageScroll) return;
    const finishedPaging = hadMoreSession.current === sessionId && !hasMore;
    hadMoreSession.current = hasMore ? sessionId : null;
    if (hasMore) {
      followRef.current = false;
    } else if (restoredSession.current !== sessionId || finishedPaging) {
      followRef.current = isNearScrollEnd(messageScroll);
    }
    let height = messageScroll.scrollHeight;
    let viewportHeight = messageScroll.clientHeight;
    let scrollTop = messageScroll.scrollTop;
    const readHeaderHeight = () =>
      reader.current?.querySelector(".reader-header")?.getBoundingClientRect().height ?? 0;
    let headerHeight = readHeaderHeight();
    const flushScrollPosition = () => {
      scrollSaveFrame.current = null;
      if (restoredSession.current !== sessionId || !shouldSavePosition.current) return;
      onReadingPositionChangeRef.current?.(readPosition(messageScroll, hasMore));
    };
    const onScroll = () => {
      // Keep the pre-resize scroll position so we can restore the original bottom gap.
      if (viewportHeight === messageScroll.clientHeight) {
        const sameContentHeight = height === messageScroll.scrollHeight;
        const nearEnd = !hasMore && isNearScrollEnd(messageScroll);
        if (sameContentHeight) scrollTop = messageScroll.scrollTop;
        if (sameContentHeight || nearEnd) followRef.current = nearEnd;
      }
      if (restoredSession.current !== sessionId) return;
      shouldSavePosition.current = true;
      if (typeof requestAnimationFrame === "function") {
        if (scrollSaveFrame.current === null) {
          scrollSaveFrame.current = requestAnimationFrame(flushScrollPosition);
        }
      } else {
        flushScrollPosition();
      }
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const nextHeight = messageScroll.scrollHeight;
            const nextViewportHeight = messageScroll.clientHeight;
            const nextHeaderHeight = readHeaderHeight();
            const headerGrowth = nextHeaderHeight - headerHeight;
            // scrollHeight rounds to whole pixels, while the header can grow by fractional pixels.
            const grewBeyondHeader =
              nextHeight - height > (headerGrowth > 0 ? headerGrowth + 1 : 0);
            if (nextViewportHeight !== viewportHeight) {
              const gap = Math.max(0, height - viewportHeight - scrollTop);
              const top = Math.max(0, nextHeight - nextViewportHeight - gap);
              if (top !== messageScroll.scrollTop) {
                setScrollTopInstant(messageScroll, top, "resize");
              }
            } else if (grewBeyondHeader && followRef.current && !hasMore) {
              setScrollTopInstant(messageScroll, nextHeight, "resize");
            }
            height = nextHeight;
            viewportHeight = nextViewportHeight;
            headerHeight = nextHeaderHeight;
            scrollTop = messageScroll.scrollTop;
          });
    if (reader.current) observer?.observe(reader.current);
    observer?.observe(messageScroll);
    messageScroll.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelScrollSave();
      observer?.disconnect();
      messageScroll.removeEventListener("scroll", onScroll);
    };
  }, [messageScroll, reader, sessionId, hasMore]);
}
