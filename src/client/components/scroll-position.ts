import type { ReadingPosition } from "../state/session-cache";

export type { ReadingPosition };

const FOLLOW_OUTPUT_THRESHOLD_PX = 96;

export type RestoreReadingPositionOutcome = "bottom" | "restored" | "skipped";

export function isNearScrollEnd(element: HTMLElement): boolean {
  return (
    element.scrollHeight - element.clientHeight - element.scrollTop < FOLLOW_OUTPUT_THRESHOLD_PX
  );
}

export function isBlankRegionClick(event: {
  target: EventTarget | null;
  currentTarget: EventTarget;
}): boolean {
  if (event.target !== event.currentTarget) return false;
  const selection = window.getSelection();
  return !selection || selection.isCollapsed;
}

export function scrollToEdge(
  element: HTMLElement | null | undefined,
  edge: "top" | "bottom",
): void {
  if (!element) return;
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  element.scrollTo({
    top: edge === "top" ? 0 : element.scrollHeight,
    behavior: reduceMotion ? "auto" : "smooth",
  });
}

function setScrollTopInstant(element: HTMLElement, top: number): void {
  if (typeof element.scrollTo === "function") {
    element.scrollTo({ top, behavior: "instant" });
  } else {
    element.scrollTop = top;
  }
}

function timelineElements(element: HTMLElement): NodeListOf<HTMLElement> {
  return element.querySelectorAll<HTMLElement>("[data-item-id]");
}

// Timeline items are rendered in monotonic top-to-bottom document flow order.
function findFirstVisibleTimelineItem(
  items: NodeListOf<HTMLElement>,
  containerTop: number,
): { item: HTMLElement; rect: DOMRect } | null {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid]!.getBoundingClientRect().bottom > containerTop) high = mid;
    else low = mid + 1;
  }
  if (low >= items.length) return null;
  const item = items[low]!;
  const rect = item.getBoundingClientRect();
  return rect.bottom > containerTop ? { item, rect } : null;
}

export function captureReadingPosition(element: HTMLElement, hasMore: boolean): ReadingPosition {
  if (!hasMore && isNearScrollEnd(element)) {
    return { mode: "bottom" };
  }
  const containerTop = element.getBoundingClientRect().top;
  const visible = findFirstVisibleTimelineItem(timelineElements(element), containerTop);
  if (visible) {
    const itemId = visible.item.dataset.itemId;
    const ordinal = Number(visible.item.dataset.itemOrdinal);
    if (itemId && Number.isFinite(ordinal)) {
      return {
        mode: "anchor",
        itemId,
        ordinal,
        offsetTop: visible.rect.top - containerTop,
        scrollTop: element.scrollTop,
      };
    }
  }
  return { mode: "offset", scrollTop: element.scrollTop };
}

function findAnchorTarget(
  items: NodeListOf<HTMLElement>,
  itemId: string,
  ordinal: number,
  allowNearest: boolean,
): { item: HTMLElement; exact: boolean } | null {
  let nearest: HTMLElement | null = null;
  for (const candidate of items) {
    if (candidate.dataset.itemId === itemId) return { item: candidate, exact: true };
    if (allowNearest && !nearest && Number(candidate.dataset.itemOrdinal) >= ordinal) {
      nearest = candidate;
    }
  }
  return nearest ? { item: nearest, exact: false } : null;
}

export function restoreReadingPosition(
  element: HTMLElement,
  position: ReadingPosition,
  hasMore: boolean,
): RestoreReadingPositionOutcome {
  if (position.mode === "bottom") {
    if (hasMore) return "skipped";
    setScrollTopInstant(element, element.scrollHeight);
    return "bottom";
  }

  const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  const scrollToClamped = (top: number) =>
    setScrollTopInstant(element, Math.max(0, Math.min(top, maxScrollTop)));

  if (position.mode === "anchor") {
    const target = findAnchorTarget(
      timelineElements(element),
      position.itemId,
      position.ordinal,
      !hasMore,
    );
    if (target) {
      const rect = target.item.getBoundingClientRect();
      // If the anchored item shrank (e.g. a collapsed plan card) so the saved intra-item
      // offset would scroll past it, align to the item's top instead.
      const collapsed =
        position.offsetTop < 0 && rect.height > 0 && -position.offsetTop >= rect.height;
      const offsetTop = target.exact && !collapsed ? position.offsetTop : 0;
      scrollToClamped(
        element.scrollTop + (rect.top - element.getBoundingClientRect().top) - offsetTop,
      );
      return "restored";
    }
    if (hasMore) return "skipped";
    scrollToClamped(position.scrollTop);
    return "restored";
  }

  if (hasMore && position.scrollTop > maxScrollTop) {
    return "skipped";
  }
  scrollToClamped(position.scrollTop);
  return "restored";
}
