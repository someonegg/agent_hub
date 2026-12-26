import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SessionMessagesResponse } from "../../shared/api-contract";

import { t } from "../i18n";
import { liveInteraction } from "../state/live-interaction";
import { hasMoreMessages } from "../state/use-session-reader";
import { EmptyState } from "./EmptyState";
import { ErrorState } from "./ErrorState";
import { EventMark } from "./EventMark";
import { isPlan, MessageItem } from "./MessageItem";
import type { ReadingPosition } from "./scroll-position";
import { ScrollEdgeButton } from "./ScrollEdgeButton";
import { buildSessionTurns } from "./session-turns";
import { SessionHeader } from "./SessionHeader";
import { SessionInteraction } from "./SessionInteraction";
import { Timeline } from "./Timeline";
import { useSessionScroll } from "./use-session-scroll";
import { useVisualViewportSync } from "./use-visual-viewport-sync";

interface SessionReaderProps {
  managementBusy?: boolean;
  management?: ReactNode;
  readingPosition?: ReadingPosition | null;
  onReadingPositionChange?: (position: ReadingPosition) => void;
  context: SessionMessagesResponse;
  tailing?: boolean;
  readerLoading: boolean;
  readerBusy: boolean;
  onLoadMore: () => void;
  error?: string | null;
  retrying?: boolean;
}

export function SessionReader({
  managementBusy,
  management,
  readingPosition = null,
  onReadingPositionChange,
  context,
  tailing = false,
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
  const hasMore = !tailing && hasMoreMessages(context);
  useSessionScroll({
    messageScroll,
    reader,
    sessionId: context.session.id,
    itemCount: context.items.length,
    hasMore,
    readerLoading,
    readingPosition,
    onReadingPositionChange,
  });
  useVisualViewportSync(reader);
  const { items, interaction } = context;
  const live = liveInteraction(interaction);
  const voiceInstructionLabel = t("voiceInstruction");
  const turns = useMemo(
    () => buildSessionTurns(items, context.session.id, voiceInstructionLabel),
    [items, context.session.id, voiceInstructionLabel],
  );
  const [preview, setPreview] = useState<{
    sessionId: string;
    items: typeof items;
    message: string;
  } | null>(null);
  // Metadata updates preserve the items array.
  const messagePreview =
    preview?.sessionId === context.session.id && preview.items === items ? preview : null;
  useEffect(() => {
    if (preview && !messagePreview) setPreview(null);
  }, [preview, messagePreview]);
  const showMessagePreview = (message: string) => {
    const next = { sessionId: context.session.id, items, message };
    setPreview(next);
    return () => setPreview((current) => (current === next ? null : current));
  };
  const latestMessage = items.at(-1) ?? null;
  const previewAutoExpandKey =
    !hasMore && latestMessage && (latestMessage.kind === "user_input" || isPlan(latestMessage))
      ? latestMessage.id
      : null;
  return (
    <section className="session-layout" aria-labelledby="session-title">
      <div className="message-region">
        <div className="message-viewport">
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
                  loading={hasMore && readerLoading}
                  readerBusy={hasMore && readerBusy}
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
          <div className="scroll-nav-layer">
            <ScrollEdgeButton
              key={context.session.id}
              scrollTarget={messageScroll}
              turns={turns}
              hasMore={hasMore}
            />
          </div>
          <div ref={setPreviewTarget} className="terminal-preview-layer" />
        </div>
        {context.session.status !== "archived" && live && dockTarget && previewTarget ? (
          <SessionInteraction
            dockTarget={dockTarget}
            previewTarget={previewTarget}
            messageScroll={messageScroll}
            managementBusy={managementBusy}
            activity={live.activity}
            contextCommand={live.contextCommand}
            contextWindow={context.session.contextWindow}
            sessionId={context.session.id}
            onMessagePreview={showMessagePreview}
            previewAutoExpandKey={previewAutoExpandKey}
          />
        ) : null}
      </div>
      <div ref={setDockTarget} className="interaction-dock" />
    </section>
  );
}
