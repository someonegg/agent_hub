import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SessionMessagesResponse } from "../../shared/api-contract";

import { t } from "../i18n";
import { hasMoreMessages } from "../state/use-session-reader";
import { EmptyState } from "./EmptyState";
import { ErrorState } from "./ErrorState";
import { EventMark } from "./EventMark";
import { MessageItem } from "./MessageItem";
import {
  captureReadingPosition,
  isNearScrollEnd,
  type ReadingPosition,
  restoreReadingPosition,
} from "./scroll-position";
import { SessionHeader } from "./SessionHeader";
import { SessionInteraction } from "./SessionInteraction";
import { Timeline } from "./Timeline";

interface SessionReaderProps {
  recoveryActions?: ReactNode;
  operationStatus?: ReactNode;
  managementBusy?: boolean;
  management?: ReactNode;
  onNavigate?: (sessionId: string) => void;
  onMessageScrollChange?: (element: HTMLDivElement | null) => void;
  readingPosition?: ReadingPosition | null;
  onReadingPositionChange?: (position: ReadingPosition) => void;
  context: SessionMessagesResponse;
  readerLoading: boolean;
  readerBusy: boolean;
  onLoadMore: () => void;
  error?: string | null;
  retrying?: boolean;
}

export function SessionReader({
  recoveryActions,
  operationStatus,
  managementBusy,
  management,
  onNavigate,
  onMessageScrollChange,
  readingPosition = null,
  onReadingPositionChange,
  context,
  readerLoading,
  readerBusy,
  onLoadMore,
  error,
  retrying,
}: SessionReaderProps) {
  useTranslation();
  const [dockTarget, setDockTarget] = useState<HTMLElement | null>(null);
  const [previewTarget, setPreviewTarget] = useState<HTMLElement | null>(null);
  const reader = useRef<HTMLDivElement | null>(null);
  const [messageScroll, setMessageScroll] = useState<HTMLDivElement | null>(null);
  const restoredSession = useRef<string | null>(null);
  const shouldSavePosition = useRef(false);
  const followRef = useRef(false);
  const onReadingPositionChangeRef = useRef(onReadingPositionChange);
  onReadingPositionChangeRef.current = onReadingPositionChange;
  const readingPositionRef = useRef(readingPosition);
  readingPositionRef.current = readingPosition;
  const hasMore = hasMoreMessages(context);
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
  const readPosition = (element: HTMLDivElement, hasMore: boolean): ReadingPosition =>
    followRef.current && !hasMore ? { mode: "bottom" } : captureReadingPosition(element, hasMore);
  useEffect(() => {
    onMessageScrollChange?.(messageScroll);
    return () => onMessageScrollChange?.(null);
  }, [messageScroll, onMessageScrollChange]);
  // Restore once per mounted session before paint so the passive scroll/ResizeObserver
  // effect sees the restored follow state without flashing the top of the timeline.
  useLayoutEffect(() => {
    if (!messageScroll) return;
    if (restoredSession.current === context.session.id) return;
    if (context.items.length === 0 && readerLoading) return;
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
    restoredSession.current = context.session.id;
  }, [messageScroll, context.session.id, context.items.length, hasMore, readerLoading]);
  // Persist the final position only on unmount/session change (not on item appends, where
  // scrollHeight can grow before ResizeObserver scrolls back to bottom).
  useLayoutEffect(() => {
    if (!messageScroll) return;
    const sessionId = context.session.id;
    const save = onReadingPositionChangeRef.current;
    return () => {
      cancelScrollSave();
      if (restoredSession.current === sessionId && shouldSavePosition.current) {
        save?.(readPosition(messageScroll, hasMoreRef.current));
      }
    };
  }, [messageScroll, context.session.id]);
  useEffect(() => {
    if (!messageScroll) return;
    const finishedPaging = hadMoreSession.current === context.session.id && !hasMore;
    hadMoreSession.current = hasMore ? context.session.id : null;
    if (hasMore) {
      followRef.current = false;
    } else if (restoredSession.current !== context.session.id || finishedPaging) {
      followRef.current = isNearScrollEnd(messageScroll);
    }
    let height = messageScroll.scrollHeight;
    let viewportHeight = messageScroll.clientHeight;
    let scrollTop = messageScroll.scrollTop;
    const flushScrollPosition = () => {
      scrollSaveFrame.current = null;
      if (restoredSession.current !== context.session.id || !shouldSavePosition.current) return;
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
      if (restoredSession.current !== context.session.id) return;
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
            if (nextViewportHeight !== viewportHeight) {
              const gap = Math.max(0, height - viewportHeight - scrollTop);
              const top = Math.max(0, nextHeight - nextViewportHeight - gap);
              if (top !== messageScroll.scrollTop) {
                messageScroll.scrollTo({ top, behavior: "instant" });
              }
            } else if (nextHeight > height && followRef.current && !hasMore) {
              messageScroll.scrollTo({ top: nextHeight, behavior: "instant" });
            }
            height = nextHeight;
            viewportHeight = nextViewportHeight;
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
  }, [messageScroll, context.session.id, hasMore]);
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
  }, []);
  const { items, interaction } = context;
  const [preview, setPreview] = useState<{
    sessionId: string;
    items: typeof items;
    message: string;
  } | null>(null);
  // The reader preserves the items array when a poll contains no displayable messages.
  const messagePreview =
    preview?.sessionId === context.session.id && preview.items === items ? preview : null;
  if (preview && !messagePreview) setPreview(null);
  const showMessagePreview = (message: string) => {
    const next = { sessionId: context.session.id, items, message };
    setPreview(next);
    return () => setPreview((current) => (current === next ? null : current));
  };
  const latestMessage = items.at(-1) ?? null;
  const previewAutoExpandKey =
    !hasMore &&
    latestMessage &&
    (latestMessage.kind === "user_input" ||
      (latestMessage.kind === "message" &&
        latestMessage.role === "assistant" &&
        latestMessage.phase === "response" &&
        latestMessage.itemType === "plan"))
      ? latestMessage.id
      : null;
  return (
    <section className="session-layout" aria-labelledby="session-title">
      <div className="message-region">
        <div ref={setMessageScroll} className="message-scroll" tabIndex={0}>
          <div ref={reader} className="reader">
            <SessionHeader
              attachCommand={interaction?.attachCommand}
              management={management}
              session={context.session}
            />
            {items.length === 0 && !readerLoading && !messagePreview ? (
              <EmptyState title={t("thisSessionHasNoMessages")}>
                {t("waitForTheSessionToUpdate")}
              </EmptyState>
            ) : null}
            {items.length > 0 || hasMore ? (
              <Timeline
                items={items}
                sessionId={context.session.id}
                hasMore={hasMore}
                loading={readerLoading}
                readerBusy={readerBusy}
                onLoadMore={onLoadMore}
              />
            ) : null}
            {messagePreview ? (
              <ol
                className="timeline message-preview"
                aria-label={t("messagePreview")}
                aria-live="polite"
              >
                <li className="trace-event human">
                  <EventMark item={{ kind: "message" }} />
                  <MessageItem
                    preview
                    sessionId={context.session.id}
                    item={{
                      kind: "message",
                      id: "preview",
                      ordinal: 0,
                      timestamp: null,
                      role: "user",
                      phase: null,
                      itemType: null,
                      markdown: messagePreview.message,
                    }}
                  />
                </li>
              </ol>
            ) : null}
            {error ? (
              <ErrorState
                title={t("couldNotLoadSession")}
                message={error}
                retryNotice={retrying ? t("automaticallyRetrying") : undefined}
              />
            ) : null}
          </div>
        </div>
        <div ref={setPreviewTarget} className="terminal-preview-layer" />
      </div>
      <div ref={setDockTarget} className="interaction-dock" />
      {context.session.status !== "archived" && dockTarget && previewTarget ? (
        <SessionInteraction
          key={context.session.id}
          dockTarget={dockTarget}
          previewTarget={previewTarget}
          messageScroll={messageScroll}
          recoveryActions={recoveryActions}
          operationStatus={operationStatus}
          managementBusy={managementBusy}
          interaction={interaction}
          onNavigate={onNavigate}
          sessionId={context.session.id}
          messagesReady={!readerLoading}
          hasMoreMessages={hasMore}
          onMessagePreview={showMessagePreview}
          previewAutoExpandKey={previewAutoExpandKey}
        />
      ) : null}
    </section>
  );
}
