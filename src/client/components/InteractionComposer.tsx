import type { ReactNode } from "react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { MAX_INTERACTION_MESSAGE_BYTES } from "../../shared/api-contract";

import { formatNumber, t } from "../i18n";
import { LocalizedError } from "../i18n/localized-error";
import { usePreferences } from "../state/preferences";
import { useSessionDraft } from "../state/session-drafts";
import { useAttachmentUpload } from "../state/use-attachment-upload";
import { formatUploadLine } from "../upload-lines";
import { AttachmentList } from "./AttachmentList";
import { AttachmentMenu } from "./AttachmentMenu";
import { RequestError } from "./RequestError";

export function InteractionComposer({
  sessionId,
  interactionAvailable,
  actionsDisabled,
  interactionSending = false,
  composerExpanded,
  composerFocusRequest,
  previewExpanded,
  error,
  errorDetail,
  onDismissError,
  onSendMessage,
  onExpandPreview,
  scrollToEnd,
}: {
  sessionId: string;
  interactionAvailable: boolean;
  actionsDisabled: boolean;
  interactionSending?: boolean;
  composerExpanded: boolean;
  composerFocusRequest: number;
  previewExpanded: boolean;
  error: string | null;
  errorDetail?: unknown;
  onDismissError: () => void;
  onSendMessage: (message: string) => Promise<void>;
  onExpandPreview: () => void;
  scrollToEnd: () => void;
}) {
  useTranslation();
  const { enterToSend } = usePreferences();
  const previewIsExpanded = useRef(previewExpanded);
  previewIsExpanded.current = previewExpanded;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { message, setMessage, attachments, addAttachment, removeAttachment, clearSentMessage } =
    useSessionDraft(sessionId);
  const composer = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (composerFocusRequest > 0) composer.current?.focus();
  }, [composerFocusRequest]);
  useEffect(() => {
    const blurWhenHidden = () => {
      if (document.hidden && document.activeElement === composer.current) composer.current?.blur();
    };
    document.addEventListener("visibilitychange", blurWhenHidden);
    return () => document.removeEventListener("visibilitychange", blurWhenHidden);
  }, []);
  const [dragging, setDragging] = useState(false);
  const interactionBlocked = actionsDisabled || interactionSending;
  const {
    uploadFiles: startUpload,
    uploadProgress,
    uploadError,
    setUploadError,
    isUploading,
  } = useAttachmentUpload(sessionId, interactionAvailable, interactionBlocked, addAttachment);
  const inputActionsDisabled = !interactionAvailable || actionsDisabled || !!uploadProgress;
  const inputBlocked = () => !interactionAvailable || interactionBlocked || isUploading();
  const uploadFiles = async (files: File[]) => {
    if (!files.length || inputBlocked()) return;
    setDragging(false);
    if (!(await startUpload(files))) return;
    requestAnimationFrame(() => {
      if (mounted.current && !composer.current?.closest("[hidden]")) composer.current?.focus();
    });
  };
  const attachmentLines = attachments.map((attachment, index) =>
    formatUploadLine(index + 1, attachment),
  );
  const outgoingMessage = attachmentLines.length
    ? attachmentLines.join("\n") + (message.length ? "\n\n" + message : "")
    : message;
  const messageBytes = new TextEncoder().encode(outgoingMessage.replace(/\r\n?/g, "\n")).byteLength;
  const messageTooLarge = messageBytes > MAX_INTERACTION_MESSAGE_BYTES;
  const messageIsBlank = !attachments.length && message.trim().length === 0;
  const send = async () => {
    if (inputBlocked() || messageIsBlank || messageTooLarge) return;
    const command = message.trimEnd();
    const shouldExpandPreview =
      !attachments.length &&
      /^\/[A-Za-z]+$/.test(command) &&
      command !== "/exit" &&
      command !== "/quit";
    await onSendMessage(outgoingMessage);
    clearSentMessage();
    requestAnimationFrame(() => {
      if (mounted.current) scrollToEnd();
    });
    if (!mounted.current || !shouldExpandPreview || previewIsExpanded.current) return;
    onExpandPreview();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // WebKit may report IME-confirming keys after composition has ended.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key !== "Enter" || (enterToSend ? event.shiftKey : !event.shiftKey)) return;
    event.preventDefault();
    if (event.repeat) return;
    void send().catch(() => undefined);
  };
  return (
    <AttachmentMenu
      interactionAvailable={interactionAvailable}
      actionsDisabled={actionsDisabled}
      interactionSending={interactionSending}
      uploadProgress={uploadProgress}
      onFiles={(files) => void uploadFiles(files)}
      onError={setUploadError}
    >
      {(attachmentMenu) => (
        <>
          {error ? (
            <div className="interaction-error" role="alert">
              <span>
                <RequestError error={errorDetail ?? error} />
              </span>
              <button
                type="button"
                onClick={onDismissError}
                aria-label={t("dismissInteractionError")}
              >
                ×
              </button>
            </div>
          ) : null}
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

          {interactionAvailable ? renderInput(attachmentMenu) : null}
        </>
      )}
    </AttachmentMenu>
  );
  function renderInput(attachmentMenu: ReactNode) {
    return (
      <div
        hidden={!composerExpanded}
        className={`interaction-composer${dragging ? " interaction-composer-dragging" : ""}`}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          const blocked = isUploading() || interactionBlocked;
          event.dataTransfer.dropEffect = blocked ? "none" : "copy";
          setDragging(!blocked);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          if (
            !event.dataTransfer.files.length &&
            !Array.from(event.dataTransfer.items ?? []).some((item) => item.kind === "file")
          )
            return;
          event.preventDefault();
          setDragging(false);
          const items = Array.from(event.dataTransfer.items ?? []);
          if (items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
            if (!isUploading()) setUploadError(new LocalizedError("foldersAreNotSupported"));
            return;
          }
          void uploadFiles(Array.from(event.dataTransfer.files));
        }}
      >
        {dragging ? <p role="status">{t("dropFilesToUpload")}</p> : null}
        <AttachmentList
          attachments={attachments}
          disabled={actionsDisabled || !!uploadProgress}
          onRemove={(id) => {
            if (!interactionSending) removeAttachment(id);
          }}
        />
        <div className="interaction-input-wrap">
          <textarea
            ref={composer}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files);
              if (!files.length) return;
              event.preventDefault();
              void uploadFiles(files);
            }}
            aria-label={t("messageToAgent")}
            value={message}
            rows={3}
            maxLength={MAX_INTERACTION_MESSAGE_BYTES}
            placeholder={t(enterToSend ? "shiftNewline" : "shiftSend")}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="interaction-actions">
            <div className="interaction-primary-actions">
              {attachmentMenu}
              <button
                type="button"
                className="interaction-send"
                aria-label={t("send")}
                title={t("send")}
                aria-disabled={inputActionsDisabled || messageIsBlank || messageTooLarge}
                onClick={() => void send().catch(() => undefined)}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21.38 2.63 2.63 10.35l7.5 3.52 3.6 7.35 7.65-18.6z" />
                  <path d="M10.13 13.88 21.38 2.63" />
                </svg>
              </button>
            </div>
          </div>
        </div>
        {messageTooLarge ? (
          <p className="interaction-message-limit" role="alert">
            {t("messageLimit", {
              size: formatNumber(messageBytes),
              limit: formatNumber(MAX_INTERACTION_MESSAGE_BYTES),
            })}
          </p>
        ) : null}
      </div>
    );
  }
}
