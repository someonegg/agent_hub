import type { ReactNode } from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type {
  InteractionKey,
  InteractionResponse,
  TerminalPreviewSnapshot,
} from "../../shared/api-contract";

import { t } from "../i18n";
import { sessionPath } from "../node-path";
import { useSessionComposerPreference } from "../state/composer-preferences";
import { useSessionDraft } from "../state/session-drafts";
import { InteractionComposer } from "./InteractionComposer";
import { InternalLink } from "./InternalLink";
import { scrollToEdge } from "./scroll-position";
import { ScrollEdgeButton } from "./ScrollEdgeButton";
import { TerminalPreview } from "./TerminalPreview";

interface InteractionRegionProps {
  sessionId: string;
  messagesReady?: boolean;
  hasMoreMessages?: boolean;
  dockTarget?: HTMLElement | null;
  previewTarget?: HTMLElement | null;
  messageScroll?: HTMLElement | null;
  recoveryActions?: ReactNode;
  operationStatus?: ReactNode;

  interaction: InteractionResponse | null;
  onNavigate?: (sessionId: string) => void;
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
  recoveryActions,
  operationStatus,
  interaction,
  onNavigate,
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
  const binding = interaction?.supported ? interaction : null;
  const state = binding?.state ?? "unavailable";
  const interactionAvailable = state === "connected";
  const activity = binding?.activity;
  const supersededBySessionId = state === "superseded" ? binding?.supersededBySessionId : null;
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
    if (composerExpanded !== null || !messagesReady || !interactionAvailable) return;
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
    interactionAvailable,
    hasMoreMessages,
    hasDraft,
    preference.expanded,
    messageScroll,
  ]);
  const scrollToEnd = () => {
    messageScroll?.scrollTo({ top: messageScroll.scrollHeight, behavior: "instant" });
  };
  const scrollButtons = (
    <>
      <ScrollEdgeButton edge="bottom" onClick={() => scrollToEdge(messageScroll, "bottom")} />
      <ScrollEdgeButton edge="top" onClick={() => scrollToEdge(messageScroll, "top")} />
    </>
  );
  const previewContentId = useId();
  const previewToggle = useRef<HTMLButtonElement | null>(null);
  const previewElement = interactionAvailable ? (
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
  ) : null;
  const dock = (
    <section className="interaction-region" aria-label={t("sessionInteraction")}>
      {interactionAvailable ? (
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
          {scrollButtons}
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
      ) : null}

      {!interactionAvailable || recoveryActions ? (
        <div className="interaction-recovery-bar">
          {!interactionAvailable ? (
            <span className="interaction-status interaction-status-warning">
              {t(recoveryStatusLabels[state])}
            </span>
          ) : null}
          {supersededBySessionId ? (
            <InternalLink
              href={sessionPath(supersededBySessionId)}
              onNavigate={onNavigate ? () => onNavigate(supersededBySessionId) : undefined}
            >
              {t("goToBoundSession")}
            </InternalLink>
          ) : null}
          {!interactionAvailable ? scrollButtons : null}
          {recoveryActions ? (
            <div className="interaction-management-actions">{recoveryActions}</div>
          ) : null}
        </div>
      ) : null}
      <div className="interaction-region-content">
        {operationStatus}
        <InteractionComposer
          sessionId={sessionId}
          interactionAvailable={interactionAvailable}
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

const recoveryStatusLabels = {
  superseded: "superseded",
  disconnected: "disconnected",
  unbound: "unbound",
  unknown: "connectionUnknown",
  unavailable: "unavailable",
} as const;
