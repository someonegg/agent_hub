import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import {
  type InteractionActivity,
  type InteractionKey,
  MAX_INTERACTION_MESSAGE_BYTES,
  type TerminalPreviewSnapshot,
} from "../../shared/api-contract";
import type { SessionContextWindow } from "../../shared/domain";

import { t } from "../i18n";
import { LocalizedError } from "../i18n/localized-error";
import { useSessionComposerPreference } from "../state/composer-preferences";
import { type DraftAttachment, useSessionDraft } from "../state/session-drafts";
import { useAttachmentUpload } from "../state/use-attachment-upload";
import { formatVoiceInstructionMessage, interactionMessageBytes } from "../upload-lines";
import { AttachmentList } from "./AttachmentList";
import { AttachmentMenu } from "./AttachmentMenu";
import { AudioRecorder, recordingFormat } from "./AudioRecorder";
import { formatContextWindowCompact, formatContextWindowDetail } from "./context-window";
import { InteractionComposer } from "./InteractionComposer";
import { RequestError } from "./RequestError";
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
  onSendContextCommand?: () => Promise<void>;
  contextWindow?: SessionContextWindow | null;
  actionsDisabled: boolean;
  // Sending suppresses concurrent actions without disabling controls.
  interactionSending?: boolean;
  error: string | null;
  errorDetail?: unknown;
  onDismissError: () => void;
  onExpandPreview: () => void;
  onSendMessage: (message: string, options?: { reportError?: boolean }) => Promise<void>;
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
  onSendContextCommand,
  contextWindow = null,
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
  const draft = useSessionDraft(sessionId);
  const { attachments } = draft;
  const hasDraft = draft.message.length > 0 || attachments.length > 0;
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
  const [previewFocusRequest, setPreviewFocusRequest] = useState(0);
  useLayoutEffect(() => {
    if (previewFocusRequest > 0)
      document.getElementById(previewContentId)?.focus({ preventScroll: true });
  }, [previewContentId, previewFocusRequest]);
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
  const onCommandSent = (focus: boolean) => {
    if (!document.getElementById(previewContentId)) onExpandPreview();
    if (focus) setPreviewFocusRequest((value) => value + 1);
  };
  const interactionBlocked = actionsDisabled || interactionSending;
  const upload = useAttachmentUpload(sessionId, interactionBlocked, draft.addAttachment);
  const { uploadProgress, uploadError, setUploadError } = upload;
  const voiceDisabled = interactionBlocked || !!uploadProgress;
  const voiceFormat = recordingFormat();
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceError, setVoiceError] = useState<unknown>(null);
  const voiceGeneration = useRef(0);
  const uploadedVoice = useRef<DraftAttachment | null>(null);
  const voiceButton = useRef<HTMLButtonElement | null>(null);
  const voiceUpload = useAttachmentUpload(sessionId, interactionBlocked, (attachment) => {
    uploadedVoice.current = attachment;
  });
  useEffect(() => {
    setVoiceRecording(false);
    setVoiceError(null);
    uploadedVoice.current = null;
    return () => {
      voiceGeneration.current += 1;
    };
  }, [sessionId]);
  const sendVoiceRecording = async (file: File): Promise<boolean> => {
    if (upload.isUploading() || voiceUpload.isUploading()) return false;
    if (interactionBlocked) {
      setVoiceError(new LocalizedError("sessionIsBusyTryAgainLater"));
      return false;
    }
    const generation = voiceGeneration.current;
    setVoiceError(null);
    voiceUpload.setUploadError(null);
    if (uploadedVoice.current?.file !== file) {
      const uploaded = await voiceUpload.uploadFiles([file], "recording");
      if (
        !uploaded ||
        voiceGeneration.current !== generation ||
        uploadedVoice.current?.file !== file
      )
        return false;
    }
    const attachment = uploadedVoice.current;
    const outgoingMessage = formatVoiceInstructionMessage(attachment, attachments);
    if (interactionMessageBytes(outgoingMessage) > MAX_INTERACTION_MESSAGE_BYTES) {
      setVoiceError(new LocalizedError("requestTooLarge"));
      return false;
    }
    try {
      await onSendMessage(outgoingMessage, {
        reportError: false,
      });
      draft.clearSentAttachments();
      if (voiceGeneration.current !== generation) return false;
      uploadedVoice.current = null;
      requestAnimationFrame(() => {
        if (voiceGeneration.current === generation) scrollToEnd();
      });
      return true;
    } catch (reason) {
      if (voiceGeneration.current === generation)
        setVoiceError(reason instanceof Error ? reason : new LocalizedError("sendFailed"));
      return false;
    }
  };
  const sendContextCommand = async () => {
    if (!onSendContextCommand || interactionBlocked) return;
    const previousFocus = document.activeElement;
    await onSendContextCommand();
    onCommandSent(document.activeElement === previousFocus);
  };
  function renderContextIndicator() {
    if (!contextWindow) return null;
    const label = `${t("contextWindow")}: ${formatContextWindowDetail(contextWindow)}`;
    const props = { className: "context-window-indicator", title: label, "aria-label": label };
    const indicator = (
      <>
        <svg
          className="context-window-icon"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m12 3 9 4.5-9 4.5-9-4.5Z" />
          <path d="m3 12 9 4.5 9-4.5" />
          <path d="m3 16.5 9 4.5 9-4.5" />
        </svg>
        <span>{formatContextWindowCompact(contextWindow)}</span>
      </>
    );
    return onSendContextCommand ? (
      <button
        {...props}
        type="button"
        aria-disabled={interactionBlocked}
        onClick={sendContextCommand}
      >
        {indicator}
      </button>
    ) : (
      <span {...props} role="img">
        {indicator}
      </span>
    );
  }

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
        <AttachmentMenu
          key={sessionId}
          actionsDisabled={actionsDisabled}
          interactionSending={interactionSending}
          uploadProgress={uploadProgress}
          onFiles={async (files, source) => {
            const uploaded = await upload.uploadFiles(files, source);
            if (uploaded && inputExpanded) setComposerFocusRequest((value) => value + 1);
            return uploaded;
          }}
          onError={setUploadError}
        />
        {voiceFormat ? (
          <button
            type="button"
            ref={voiceButton}
            className="voice-instruction-trigger"
            aria-label={t("voiceInstruction")}
            title={t("voiceInstruction")}
            aria-disabled={voiceDisabled}
            onClick={() => {
              if (interactionBlocked || upload.isUploading()) return;
              setVoiceError(null);
              voiceUpload.setUploadError(null);
              setVoiceRecording(true);
            }}
          >
            <svg
              className="voice-instruction-icon"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0" />
              <path d="M12 18v3" />
              <path d="M8 21h8" />
            </svg>
          </button>
        ) : null}
        <div className="toolbar-session">
          {renderContextIndicator()}
          {activity === "working" || activity === "idle" ? (
            <span
              className={`terminal-activity terminal-activity-${activity}`}
              role="status"
              aria-label={t(activity)}
              title={t(activity)}
            >
              <span className="terminal-activity-dot" aria-hidden="true" />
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
      </div>
      <div className="interaction-region-content">
        <InteractionComposer
          draft={draft}
          upload={upload}
          actionsDisabled={actionsDisabled}
          interactionSending={interactionSending}
          composerExpanded={inputExpanded}
          composerFocusRequest={composerFocusRequest}
          error={error}
          errorDetail={errorDetail}
          onDismissError={onDismissError}
          onSendMessage={onSendMessage}
          onCommandSent={onCommandSent}
          scrollToEnd={scrollToEnd}
        />
      </div>
      {voiceRecording && voiceFormat ? (
        <AudioRecorder
          format={voiceFormat}
          mode="send"
          disabled={voiceDisabled}
          uploadProgress={voiceUpload.uploadProgress}
          error={voiceError ?? voiceUpload.uploadError}
          errorSummary={voiceError ? "sendFailed" : "uploadFailed"}
          onUpload={sendVoiceRecording}
          onClose={() => {
            setVoiceRecording(false);
            setVoiceError(null);
            voiceUpload.setUploadError(null);
            uploadedVoice.current = null;
            voiceButton.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </section>
  );
  return (
    <>
      {previewTarget ? createPortal(previewElement, previewTarget) : previewElement}
      {attachments.length || uploadProgress || uploadError ? (
        <div className="pending-uploads">
          <AttachmentList
            attachments={attachments}
            disabled={actionsDisabled || !!uploadProgress}
            onRemove={(id) => {
              if (!interactionSending) draft.removeAttachment(id);
            }}
          />
          {uploadProgress ? (
            <p className="interaction-upload-progress" role="status">
              {uploadProgress}
            </p>
          ) : null}
          {uploadError ? (
            <div className="interaction-error" role="alert">
              <span>
                <RequestError error={uploadError} />
              </span>
              <button
                type="button"
                aria-label={t("dismissUploadError")}
                onClick={() => setUploadError(null)}
              >
                ×
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {dockTarget ? createPortal(dock, dockTarget) : dock}
    </>
  );
}
