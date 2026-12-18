import type { ReadingPosition } from "../state/session-cache";

export type { ReadingPosition };

const FOLLOW_OUTPUT_THRESHOLD_PX = 96;
const MIN_SCROLL_EDGE_RANGE_PX = FOLLOW_OUTPUT_THRESHOLD_PX;
const EDGE_TOLERANCE_PX = 24;
const DIRECTION_CHANGE_PX = 24;

export const SCROLL_ADJUSTED = "ahub:scroll-adjusted";
type ScrollAdjustment = "restore" | "resize";

export type RestoreReadingPositionOutcome = "bottom" | "restored" | "skipped";

export type ScrollEdge = "top" | "bottom";

export function isNearScrollEnd(element: HTMLElement): boolean {
  return (
    element.scrollHeight - element.clientHeight - element.scrollTop < FOLLOW_OUTPUT_THRESHOLD_PX
  );
}

export function getFarthestScrollEdge(element: HTMLElement | null | undefined): ScrollEdge | null {
  if (!element) return null;
  const maxScrollTop = element.scrollHeight - element.clientHeight;
  if (maxScrollTop < MIN_SCROLL_EDGE_RANGE_PX) return null;
  return element.scrollTop >= maxScrollTop / 2 ? "top" : "bottom";
}

function smoothScrollBehavior(): ScrollBehavior {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

export function scrollToEdge(element: HTMLElement | null | undefined, edge: ScrollEdge): void {
  if (!element) return;
  element.scrollTo({
    top: edge === "top" ? 0 : element.scrollHeight,
    behavior: smoothScrollBehavior(),
  });
}

export function findCurrentTimelineOrdinal(
  element: HTMLElement | null | undefined,
  topMarginPx = 24,
): number | null {
  if (!element) return null;
  const containerTop = element.getBoundingClientRect().top + topMarginPx;
  const visible = findFirstVisibleTimelineItem(timelineElements(element), containerTop);
  if (!visible) return null;
  const ordinal = Number(visible.item.dataset.itemOrdinal);
  return Number.isFinite(ordinal) ? ordinal : null;
}

const HIGHLIGHT_CLASS = "turn-jump-highlight";
const HIGHLIGHT_DURATION_MS = 1100;
const highlightTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function scrollToTimelineItem(
  element: HTMLElement | null | undefined,
  itemId: string,
  topOffsetPx = 16,
): boolean {
  if (!element || !itemId) return false;
  const target = findAnchorTarget(element, itemId, 0, false);
  if (!target) return false;
  const containerTop = element.getBoundingClientRect().top;
  const targetTop = target.item.getBoundingClientRect().top;
  const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  const nextTop = Math.max(
    0,
    Math.min(maxScrollTop, element.scrollTop + (targetTop - containerTop) - topOffsetPx),
  );
  element.scrollTo({
    top: nextTop,
    behavior: smoothScrollBehavior(),
  });

  const existingTimer = highlightTimers.get(target.item);
  if (existingTimer) clearTimeout(existingTimer);
  target.item.classList.remove(HIGHLIGHT_CLASS);
  void target.item.offsetWidth;
  target.item.classList.add(HIGHLIGHT_CLASS);
  highlightTimers.set(
    target.item,
    setTimeout(() => {
      target.item.classList.remove(HIGHLIGHT_CLASS);
      highlightTimers.delete(target.item);
    }, HIGHLIGHT_DURATION_MS),
  );
  return true;
}

function targetAtEdge(top: number, range: number): ScrollEdge | null {
  if (top <= EDGE_TOLERANCE_PX) return "bottom";
  if (range - top <= EDGE_TOLERANCE_PX) return "top";
  return null;
}

export function createScrollEdgeTracker(element: HTMLElement) {
  let direction = getFarthestScrollEdge(element);
  let extreme = element.scrollTop;
  let height = element.scrollHeight;
  let viewport = element.clientHeight;

  return function sample(adjustment?: ScrollAdjustment): ScrollEdge | null {
    const { scrollHeight, clientHeight, scrollTop } = element;
    const resized = height !== scrollHeight || viewport !== clientHeight;
    height = scrollHeight;
    viewport = clientHeight;
    const range = height - viewport;
    const top = Math.max(0, Math.min(range, scrollTop));

    if (adjustment === "restore" || range < MIN_SCROLL_EDGE_RANGE_PX || !direction) {
      direction = getFarthestScrollEdge(element);
      extreme = top;
      return direction;
    }

    if (resized || adjustment === "resize") {
      extreme = top;
    } else {
      // Leaving an edge has only one possible direction. Elsewhere ignore small reversals.
      const delta = top - extreme;
      const leavingEdge = targetAtEdge(extreme, range) !== null;
      if (delta !== 0 && (leavingEdge || Math.abs(delta) >= DIRECTION_CHANGE_PX)) {
        direction = delta > 0 ? "bottom" : "top";
      }
      extreme = direction === "bottom" ? Math.max(extreme, top) : Math.min(extreme, top);
    }

    // Temporary clamping before resize compensation must not overwrite the direction.
    return targetAtEdge(top, range) ?? direction;
  };
}

export function setScrollTopInstant(
  element: HTMLElement,
  top: number,
  reason: ScrollAdjustment,
): void {
  if (typeof element.scrollTo === "function") {
    element.scrollTo({ top, behavior: "instant" });
  } else {
    element.scrollTop = top;
  }
  // Resize observers may run before or after compensation. Rebase before the queued scroll event.
  element.dispatchEvent(new CustomEvent(SCROLL_ADJUSTED, { detail: reason }));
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

function findNearestByOrdinal(items: NodeListOf<HTMLElement>, ordinal: number): HTMLElement | null {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (Number(items[mid]!.dataset.itemOrdinal) >= ordinal) high = mid;
    else low = mid + 1;
  }
  return low < items.length ? items[low]! : null;
}

function findAnchorTarget(
  element: HTMLElement,
  itemId: string,
  ordinal: number,
  allowNearest: boolean,
): { item: HTMLElement; exact: boolean } | null {
  let items: NodeListOf<HTMLElement> | undefined;
  let exact: HTMLElement | null = null;
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function" && !itemId.includes("\0")) {
    exact = element.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`);
  } else {
    items = timelineElements(element);
    for (const item of items) {
      if (item.dataset.itemId === itemId) {
        exact = item;
        break;
      }
    }
  }
  if (exact) return { item: exact, exact: true };
  if (!allowNearest) return null;
  const nearest = findNearestByOrdinal(items ?? timelineElements(element), ordinal);
  return nearest ? { item: nearest, exact: false } : null;
}

export function restoreReadingPosition(
  element: HTMLElement,
  position: ReadingPosition,
  hasMore: boolean,
): RestoreReadingPositionOutcome {
  if (position.mode === "bottom") {
    if (hasMore) return "skipped";
    setScrollTopInstant(element, element.scrollHeight, "restore");
    return "bottom";
  }

  const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  const scrollToClamped = (top: number) =>
    setScrollTopInstant(element, Math.max(0, Math.min(top, maxScrollTop)), "restore");

  if (position.mode === "anchor") {
    const target = findAnchorTarget(element, position.itemId, position.ordinal, !hasMore);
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
