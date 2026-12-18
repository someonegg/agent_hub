import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { t } from "../i18n";
import {
  createScrollEdgeTracker,
  findCurrentTimelineOrdinal,
  getFarthestScrollEdge,
  SCROLL_ADJUSTED,
  type ScrollEdge,
  scrollToEdge,
  scrollToTimelineItem,
} from "./scroll-position";
import { findTurnIndexByOrdinal, type SessionTurn } from "./session-turns";
import { SessionTurnPicker } from "./SessionTurnPicker";

const EMPTY_TURNS: readonly SessionTurn[] = [];
const BOTTOM_SNAP_PX = 16;
const MIN_TURNS_FOR_PICKER = 3;
const SCROLL_ACTIVE_MS = 1200;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

interface ScrollEdgeButtonProps {
  scrollTarget?: HTMLElement | null;
  turns?: readonly SessionTurn[];
  hasMore?: boolean;
}

export function ScrollEdgeButton({
  scrollTarget,
  turns = EMPTY_TURNS,
  hasMore = false,
}: ScrollEdgeButtonProps) {
  useTranslation();
  const [edge, setEdge] = useState<ScrollEdge | null>(() => getFarthestScrollEdge(scrollTarget));
  const [currentTurnIndex, setCurrentTurnIndex] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scrollActive, setScrollActive] = useState(false);

  const tracker = useRef<ReturnType<typeof createScrollEdgeTracker> | null>(null);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const turnPinned = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const turnSyncFrame = useRef<number | null>(null);

  const syncCurrentTurn = useCallback(() => {
    if (!scrollTarget || turnPinned.current) return;
    const list = turnsRef.current;
    if (list.length === 0) return;
    const range = Math.max(0, scrollTarget.scrollHeight - scrollTarget.clientHeight);
    if (!hasMoreRef.current && range > 0 && range - scrollTarget.scrollTop <= BOTTOM_SNAP_PX) {
      setCurrentTurnIndex(list.length - 1);
      return;
    }
    const ordinal = findCurrentTimelineOrdinal(scrollTarget);
    if (ordinal !== null) {
      const nextIndex = findTurnIndexByOrdinal(list, ordinal);
      if (nextIndex >= 0) setCurrentTurnIndex(nextIndex);
    }
  }, [scrollTarget]);

  const scheduleTurnSync = useCallback(() => {
    if (typeof requestAnimationFrame !== "function") {
      syncCurrentTurn();
      return;
    }
    if (turnSyncFrame.current !== null) return;
    let executed = false;
    const frameId = requestAnimationFrame(() => {
      executed = true;
      turnSyncFrame.current = null;
      syncCurrentTurn();
    });
    if (!executed) turnSyncFrame.current = frameId;
  }, [syncCurrentTurn]);

  const syncEdge = useCallback(() => {
    setEdge(tracker.current?.() ?? null);
  }, []);

  useEffect(() => {
    if (!scrollTarget) {
      setEdge(null);
      return;
    }
    const sample = createScrollEdgeTracker(scrollTarget);
    tracker.current = sample;
    let adjustedScrollTop: number | null = null;
    let scrollActiveTimer: ReturnType<typeof setTimeout> | undefined;
    const onAdjustment = (event: Event) => {
      turnPinned.current = false;
      adjustedScrollTop = scrollTarget.scrollTop;
      if (event instanceof CustomEvent) setEdge(sample(event.detail));
      syncCurrentTurn();
    };
    const onUserScrollIntent = () => {
      adjustedScrollTop = null;
      if (turnPinned.current) {
        turnPinned.current = false;
        scheduleTurnSync();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === scrollTarget) onUserScrollIntent();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) onUserScrollIntent();
    };
    const onScroll = () => {
      syncEdge();
      scheduleTurnSync();
      const adjustedTop = adjustedScrollTop;
      adjustedScrollTop = null;
      if (adjustedTop === null || Math.abs(scrollTarget.scrollTop - adjustedTop) > 1) {
        setScrollActive(true);
        clearTimeout(scrollActiveTimer);
        scrollActiveTimer = setTimeout(() => {
          scrollActiveTimer = undefined;
          setScrollActive(false);
        }, SCROLL_ACTIVE_MS);
      }
    };
    syncEdge();
    syncCurrentTurn();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            syncEdge();
            scheduleTurnSync();
          });
    observer?.observe(scrollTarget);
    if (scrollTarget.firstElementChild) observer?.observe(scrollTarget.firstElementChild);
    scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    scrollTarget.addEventListener("wheel", onUserScrollIntent, { passive: true });
    scrollTarget.addEventListener("touchstart", onUserScrollIntent, { passive: true });
    scrollTarget.addEventListener("pointerdown", onPointerDown, { passive: true });
    scrollTarget.addEventListener("keydown", onKeyDown);
    scrollTarget.addEventListener(SCROLL_ADJUSTED, onAdjustment);
    return () => {
      tracker.current = null;
      if (turnSyncFrame.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(turnSyncFrame.current);
        turnSyncFrame.current = null;
      }
      clearTimeout(scrollActiveTimer);
      setScrollActive(false);
      observer?.disconnect();
      scrollTarget.removeEventListener("scroll", onScroll);
      scrollTarget.removeEventListener("wheel", onUserScrollIntent);
      scrollTarget.removeEventListener("touchstart", onUserScrollIntent);
      scrollTarget.removeEventListener("pointerdown", onPointerDown);
      scrollTarget.removeEventListener("keydown", onKeyDown);
      scrollTarget.removeEventListener(SCROLL_ADJUSTED, onAdjustment);
    };
  }, [scrollTarget, syncEdge, syncCurrentTurn, scheduleTurnSync]);

  useEffect(() => {
    syncCurrentTurn();
  }, [turns, hasMore, syncCurrentTurn]);

  const showTurns = edge !== null && turns.length >= MIN_TURNS_FOR_PICKER;

  useEffect(() => {
    if (!showTurns && pickerOpen) setPickerOpen(false);
  }, [showTurns, pickerOpen]);

  const closePicker = useCallback((restoreFocus = false) => {
    setPickerOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const handleJumpToTurn = useCallback(
    (turn: SessionTurn) => {
      setPickerOpen(false);
      if (!scrollToTimelineItem(scrollTarget, turn.anchorId)) return;
      turnPinned.current = true;
      setCurrentTurnIndex(turn.index);
      syncEdge();
      scrollTarget?.focus?.({ preventScroll: true });
    },
    [scrollTarget, syncEdge],
  );

  if (edge === null) {
    return null;
  }

  const edgeLabel = edge === "bottom" ? t("scrollToBottom") : t("scrollToTop");
  const totalLabel = hasMore ? `${turns.length}+` : `${turns.length}`;
  const clampedIndex = Math.min(Math.max(0, currentTurnIndex), Math.max(0, turns.length - 1));
  const triggerLabel = t("openTurnNavigation", {
    current: clampedIndex + 1,
    total: totalLabel,
  });
  const active = pickerOpen || scrollActive;

  return (
    <div className="scroll-nav-region">
      <div
        className={active ? "scroll-nav-pill active" : "scroll-nav-pill"}
        role={showTurns ? "group" : undefined}
        aria-label={showTurns ? t("turnNavigation") : undefined}
      >
        <button
          type="button"
          className="scroll-edge-button"
          aria-label={edgeLabel}
          title={edgeLabel}
          onPointerEnter={syncEdge}
          onFocus={syncEdge}
          onClick={() => {
            turnPinned.current = false;
            scrollToEdge(scrollTarget, edge);
            syncEdge();
            scheduleTurnSync();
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

        {showTurns ? (
          <button
            ref={triggerRef}
            type="button"
            className="turn-trigger-button"
            aria-expanded={pickerOpen}
            aria-haspopup="dialog"
            aria-label={triggerLabel}
            title={triggerLabel}
            onClick={() => {
              syncCurrentTurn();
              setPickerOpen((open) => !open);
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
              <path d="M3 4.5h10M3 8h7M3 11.5h10" />
            </svg>
          </button>
        ) : null}
      </div>

      {showTurns && pickerOpen ? (
        <SessionTurnPicker
          turns={turns}
          currentTurnIndex={clampedIndex}
          hasMore={hasMore}
          triggerRef={triggerRef}
          onClose={closePicker}
          onJumpToTurn={handleJumpToTurn}
        />
      ) : null}
    </div>
  );
}
