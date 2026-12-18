import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type {
  InteractionActivity,
  InteractionKey,
  TerminalPreviewSnapshot,
} from "../../shared/api-contract";

import { t } from "../i18n";
import { useSessionComposerPreference } from "../state/composer-preferences";
import { useSessionDraft } from "../state/session-drafts";
import { InteractionComposer } from "./InteractionComposer";
import { setScrollTopInstant } from "./scroll-position";
import { TerminalPreview } from "./TerminalPreview";

interface InteractionRegionProps {
  sessionId: string;
  messagesReady?: boolean;
  hasMoreMessages?: boolean;
  dockTarget?: HTMLElement | null;
  previewTarget?: HTMLElement | null;
  messageScroll?: HTMLElement | null;
  activity?: InteractionActivity;
  actionsDisabled: boolean;
  // Sending suppresses concurrent actions without disabling controls.
  interactionSending?: boolean;
  error: string | null;
  errorDetail?: unknown;
  onDismissError: () => void;
  onExpandPreview: () => void;
  onSendMessage: (message: string) => Promise<void>;
  onSendKeys: (keys: readonly InteractionKey[]) => Promise<void>;
  preview: TerminalPreviewSnapshot | null;
  previewBusy: boolean;
  previewStopped: boolean;
  onRetryPreview: () => void;
  previewError: string | null;
  previewErrorDetail?: unknown;
  previewExpanded: boolean;
  onTogglePreview: () => void;
}

export function InteractionRegion({
  sessionId,
  messagesReady = true,
  hasMoreMessages = false,
  dockTarget,
  previewTarget,
  messageScroll,
  activity = null,
  actionsDisabled,
  interactionSending = false,
  error,
  errorDetail,
  onDismissError,
  onSendMessage,
  onExpandPreview,
  onSendKeys,
  preview,
  previewBusy,
  previewStopped,
  onRetryPreview,
  previewError,
  previewErrorDetail,
  previewExpanded,
  onTogglePreview,
}: InteractionRegionProps) {
  useTranslation();
  const preference = useSessionComposerPreference(sessionId);
  const { message, attachments } = useSessionDraft(sessionId);
  const hasDraft = message.length > 0 || attachments.length > 0;
  const [composerExpanded, setComposerExpanded] = useState<boolean | null>(null);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const inputExpanded = composerExpanded ?? true;
  const previousPreference = useRef(preference.expanded);
  useLayoutEffect(() => {
    if (previousPreference.current === preference.expanded) return;
    previousPreference.current = preference.expanded;
    if (preference.expanded !== undefined) setComposerExpanded(preference.expanded);
  }, [preference.expanded]);
  useLayoutEffect(() => {
    if (composerExpanded !== null || !messagesReady) return;
    const scroll = messageScroll;
    const timeline = scroll?.querySelector<HTMLElement>(".timeline");
    const longConversation =
      hasMoreMessages ||
      (!!scroll &&
        !!timeline &&
        scroll.scrollTop +
          timeline.getBoundingClientRect().bottom -
          scroll.getBoundingClientRect().top >
          scroll.clientHeight);
    setComposerExpanded(hasDraft || (preference.expanded ?? !longConversation));
  }, [
    composerExpanded,
    messagesReady,
    hasMoreMessages,
    hasDraft,
    preference.expanded,
    messageScroll,
  ]);
  const scrollToEnd = () => {
    if (messageScroll) {
      setScrollTopInstant(messageScroll, messageScroll.scrollHeight, "restore");
    }
  };
  const previewContentId = useId();
  const previewToggle = useRef<HTMLButtonElement | null>(null);
  const previewElement = (
    <TerminalPreview
      preview={preview}
      previewBusy={previewBusy}
      previewStopped={previewStopped}
      previewError={previewError}
      previewErrorDetail={previewErrorDetail}
      previewExpanded={previewExpanded}
      contentId={previewContentId}
      actionsDisabled={actionsDisabled}
      interactionSending={interactionSending}
      onSendKeys={onSendKeys}
      onRetry={onRetryPreview}
      onToggle={() => {
        onTogglePreview();
        previewToggle.current?.focus({ preventScroll: true });
      }}
    />
  );
  const dock = (
    <section className="interaction-region" aria-label={t("sessionInteraction")}>
      <div className="interaction-toolbar">
        <button
          type="button"
          className="composer-toggle"
          aria-expanded={inputExpanded}
          onClick={() => {
            const expanded = !inputExpanded;
            setComposerExpanded(expanded);
            preference.setExpanded(expanded);
            if (expanded) setComposerFocusRequest((value) => value + 1);
          }}
        >
          <svg
            className="composer-toggle-icon"
            width="8"
            height="8"
            viewBox="0 0 8 8"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d={inputExpanded ? "M0 2h8L4 6z" : "M2 0v8l4-4z"} />
          </svg>
          <span>{t("inputArea")}</span>
        </button>
        {activity === "working" || activity === "idle" ? (
          <span className={`terminal-activity terminal-activity-${activity}`} role="status">
            <span className="terminal-activity-dot" aria-hidden="true" />
            {t(activity)}
          </span>
        ) : null}
        <button
          type="button"
          ref={previewToggle}
          className="terminal-preview-toggle"
          aria-expanded={previewExpanded}
          aria-pressed={previewExpanded}
          aria-label={t("terminalPreview")}
          aria-controls={previewContentId}
          onClick={onTogglePreview}
        >
          <svg
            className="preview-icon"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="m7 9 3 3-3 3M13 15h4" />
          </svg>
          <span>{t("terminalPreview")}</span>
        </button>
      </div>
      <div className="interaction-region-content">
        <InteractionComposer
          sessionId={sessionId}
          actionsDisabled={actionsDisabled}
          interactionSending={interactionSending}
          composerExpanded={inputExpanded}
          composerFocusRequest={composerFocusRequest}
          previewExpanded={previewExpanded}
          error={error}
          errorDetail={errorDetail}
          onDismissError={onDismissError}
          onSendMessage={onSendMessage}
          onExpandPreview={onExpandPreview}
          scrollToEnd={scrollToEnd}
        />
      </div>
    </section>
  );
  return (
    <>
      {previewTarget ? createPortal(previewElement, previewTarget) : previewElement}
      {dockTarget ? createPortal(dock, dockTarget) : dock}
    </>
  );
}
