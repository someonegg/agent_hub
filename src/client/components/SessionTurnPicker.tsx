import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { locale, t } from "../i18n";
import type { SessionTurn } from "./session-turns";

const DAY_DIVIDER_THRESHOLD = 12;
const MOBILE_BREAKPOINT_PX = 768;
const MOBILE_MEDIA_QUERY = `(width < ${MOBILE_BREAKPOINT_PX}px)`;
const DESKTOP_MAX_HEIGHT_PX = 288;

interface SessionTurnPickerProps {
  turns: readonly SessionTurn[];
  currentTurnIndex: number;
  hasMore: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: (restoreFocus?: boolean) => void;
  onJumpToTurn: (turn: SessionTurn) => void;
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function mobileMediaQuery(): MediaQueryList | null {
  if (typeof window === "undefined") return null;
  const media = window.matchMedia?.(MOBILE_MEDIA_QUERY);
  return media && typeof media.addEventListener === "function" ? media : null;
}

function readIsMobile(media = mobileMediaQuery()): boolean {
  if (typeof window === "undefined") return false;
  return media ? media.matches : window.innerWidth < MOBILE_BREAKPOINT_PX;
}

export function SessionTurnPicker({
  turns,
  currentTurnIndex,
  hasMore,
  triggerRef,
  onClose,
  onJumpToTurn,
}: SessionTurnPickerProps) {
  useTranslation();
  const [focusedIndex, setFocusedIndex] = useState(() =>
    turns.length > 0 ? Math.min(Math.max(0, currentTurnIndex), turns.length - 1) : -1,
  );
  const [isMobile, setIsMobile] = useState(() => readIsMobile());
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const currentLocale = locale();
  const formattedTurns = useMemo(() => {
    const dates = turns.map((turn) => {
      if (!turn.timestamp) return null;
      const date = new Date(turn.timestamp);
      return Number.isNaN(date.getTime()) ? null : date;
    });
    const firstDate = dates.find((date) => date !== null);
    const firstDay = firstDate && localDayKey(firstDate);
    const showDayDividers =
      turns.length >= DAY_DIVIDER_THRESHOLD &&
      dates.some((date) => date && localDayKey(date) !== firstDay);
    const timeFormatter = new Intl.DateTimeFormat(currentLocale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const dayFormatter = showDayDividers
      ? new Intl.DateTimeFormat(currentLocale, { month: "short", day: "numeric" })
      : null;
    let lastDayKey: string | null = null;
    return turns.map((turn, index) => {
      const date = dates[index] ?? null;
      const dayKey = dayFormatter && date ? localDayKey(date) : null;
      const dayLabel =
        dayFormatter && date && dayKey !== lastDayKey ? dayFormatter.format(date) : null;
      if (dayKey) lastDayKey = dayKey;
      return {
        turn,
        dayLabel,
        timeLabel: date ? timeFormatter.format(date) : null,
      };
    });
  }, [turns, currentLocale]);

  useEffect(() => {
    const media = mobileMediaQuery();
    const sync = () => setIsMobile(readIsMobile(media));
    sync();
    if (media) {
      media.addEventListener("change", sync);
      return () => media.removeEventListener("change", sync);
    }
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  useEffect(() => {
    setFocusedIndex((prev) => Math.min(prev, turns.length - 1));
  }, [turns.length]);

  useLayoutEffect(() => {
    const position = () => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (isMobile) {
        dialog.style.left = "";
        dialog.style.bottom = "";
        dialog.style.maxHeight = "";
        return;
      }
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = dialog.offsetWidth || Math.min(390, window.innerWidth - 24);
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
      const availableAbove = rect.top - 20;
      const maxHeight =
        availableAbove >= 140
          ? Math.min(DESKTOP_MAX_HEIGHT_PX, availableAbove)
          : Math.max(120, Math.min(DESKTOP_MAX_HEIGHT_PX, window.innerHeight - 24));
      const desiredBottom = window.innerHeight - rect.top + 8;
      const bottom = Math.max(12, Math.min(window.innerHeight - maxHeight - 12, desiredBottom));
      dialog.style.left = `${left}px`;
      dialog.style.bottom = `${bottom}px`;
      dialog.style.maxHeight = `${maxHeight}px`;
    };
    position();
    if (isMobile) return;
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [isMobile, triggerRef]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const activeOption = dialogRef.current?.querySelector<HTMLElement>(".turn-option.active");
      if (activeOption) {
        activeOption.scrollIntoView?.({ block: "center", behavior: "instant" });
        activeOption.focus({ preventScroll: true });
      } else {
        dialogRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !dialogRef.current?.contains(event.target) &&
        !triggerRef.current?.contains(event.target) &&
        !backdropRef.current?.contains(event.target)
      ) {
        onClose(false);
      }
    };
    const onDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onDocumentKeyDown);
    };
  }, [onClose, triggerRef]);

  const moveFocus = (nextIndex: number) => {
    if (turns.length === 0) return;
    const wrapped = (nextIndex + turns.length) % turns.length;
    setFocusedIndex(wrapped);
    const option = dialogRef.current?.querySelector<HTMLElement>(`[data-list-index="${wrapped}"]`);
    if (option) {
      option.focus({ preventScroll: true });
      option.scrollIntoView?.({ block: "nearest" });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      onClose(true);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? focusedIndex + 1 : Math.max(0, focusedIndex) - 1);
      return;
    }
    if ((event.key === "Enter" || event.key === " ") && !event.nativeEvent.isComposing) {
      const target = turns[focusedIndex >= 0 ? focusedIndex : 0];
      if (target) {
        event.preventDefault();
        onJumpToTurn(target);
      }
    }
  };

  const content = (
    <>
      {isMobile ? (
        <div
          ref={backdropRef}
          className="turn-picker-backdrop"
          aria-hidden="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onClose(false)}
        />
      ) : null}
      <div
        ref={dialogRef}
        className="turn-picker-popover"
        role="dialog"
        aria-modal={isMobile || undefined}
        aria-label={t("turnNavigation")}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="turn-picker-list">
          <div role="listbox" aria-label={t("turnList")}>
            {formattedTurns.map(({ turn, dayLabel, timeLabel }, listIndex) => {
              const isActive = turn.index === currentTurnIndex;
              const isFocused = listIndex === focusedIndex;

              return (
                <Fragment key={turn.anchorId}>
                  {dayLabel ? (
                    <div className="turn-picker-day-divider" role="presentation">
                      {dayLabel}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    tabIndex={isFocused || (focusedIndex < 0 && listIndex === 0) ? 0 : -1}
                    data-list-index={listIndex}
                    className={`turn-option${isActive ? " active" : ""}${isFocused ? " focused" : ""}`}
                    onFocus={() => setFocusedIndex(listIndex)}
                    onClick={() => onJumpToTurn(turn)}
                  >
                    <span className="turn-option-num">#{turn.number}</span>
                    <span className="turn-option-text">
                      {turn.summary || t("turnFallbackLabel", { number: turn.number })}
                    </span>
                    {turn.messageCount > 1 ? (
                      <span
                        className="turn-option-count"
                        title={t("turnMessageCount", { count: turn.messageCount })}
                      >
                        +{turn.messageCount - 1}
                      </span>
                    ) : null}
                    {timeLabel ? <span className="turn-option-time">{timeLabel}</span> : null}
                  </button>
                </Fragment>
              );
            })}
          </div>
          {hasMore ? (
            <div className="turn-picker-more">
              {t("loadedTurnsHasMore", { count: turns.length })}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );

  return createPortal(content, document.body);
}
