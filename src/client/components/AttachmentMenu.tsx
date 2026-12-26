import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { t } from "../i18n";
import { LocalizedError } from "../i18n/localized-error";
import { AudioRecorder, recordingFormat } from "./AudioRecorder";

interface AttachmentMenuProps {
  actionsDisabled: boolean;
  interactionSending?: boolean;
  uploadProgress: string | null;
  onFiles: (files: File[], source?: "recording") => Promise<boolean>;
  onError: (error: LocalizedError | null) => void;
}

export function AttachmentMenu({
  actionsDisabled,
  interactionSending = false,
  uploadProgress,
  onFiles,
  onError,
}: AttachmentMenuProps) {
  useTranslation();
  const [recording, setRecording] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const format = attachmentsOpen || recording ? recordingFormat() : undefined;
  const attachmentButton = useRef<HTMLButtonElement | null>(null);
  const attachmentMenu = useRef<HTMLDivElement | null>(null);
  const photoInput = useRef<HTMLInputElement | null>(null);
  const imagesInput = useRef<HTMLInputElement | null>(null);
  const filesInput = useRef<HTMLInputElement | null>(null);
  const menuItems = [
    {
      key: "photo",
      label: t("takePhoto"),
      input: photoInput,
      accept: "image/*",
      capture: "environment",
    },
    {
      key: "images",
      label: t("chooseImages"),
      input: imagesInput,
      accept: "image/*",
      multiple: true,
    },
    ...(format ? [{ key: "audio", label: t("recordAudio"), input: null }] : []),
    { key: "files", label: t("chooseFiles"), input: filesInput, multiple: true },
  ] as const;
  const attachmentMenuId = useId();
  const attachDisabled = actionsDisabled || interactionSending || !!uploadProgress;
  const openAttachments = () => {
    if (attachDisabled) return;
    setAttachmentsOpen(true);
  };
  const closeAttachments = (restoreFocus = true) => {
    setAttachmentsOpen(false);
    if (restoreFocus) attachmentButton.current?.focus();
  };
  const onAttachmentMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAttachments();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const button = attachmentButton.current;
      const buttons = button?.parentElement
        ? Array.from(
            button.parentElement.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
          ).filter((candidate) => !attachmentMenu.current?.contains(candidate))
        : [];
      const next = button ? buttons[buttons.indexOf(button) + 1] : undefined;
      closeAttachments(event.shiftKey || !next);
      if (!event.shiftKey) next?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
    );
    let next: number;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else {
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const direction = event.key === "ArrowDown" ? 1 : -1;
      next = (index + direction + items.length) % items.length;
    }
    items[next]?.focus();
  };
  useEffect(() => {
    if (!attachmentsOpen) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !attachmentMenu.current?.contains(event.target) &&
        !attachmentButton.current?.contains(event.target)
      )
        closeAttachments();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [attachmentsOpen]);
  useLayoutEffect(() => {
    if (!attachmentsOpen) return;
    const position = () => {
      const button = attachmentButton.current?.getBoundingClientRect();
      const menu = attachmentMenu.current;
      if (!button || !menu) return;
      const top = Math.min(window.innerHeight - 8, Math.max(12, button.top));
      const left = Math.min(
        Math.max(8, button.left),
        Math.max(8, window.innerWidth - menu.offsetWidth - 8),
      );
      menu.style.left = `${left}px`;
      menu.style.bottom = `${window.innerHeight - top + 4}px`;
      menu.style.maxHeight = `${Math.max(0, top - 12)}px`;
    };
    position();
    attachmentMenu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [attachmentsOpen]);
  useEffect(() => {
    if (actionsDisabled || uploadProgress) setAttachmentsOpen(false);
  }, [actionsDisabled, uploadProgress]);
  const chooseFiles = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length) return;
    if (actionsDisabled || interactionSending) {
      onError(new LocalizedError("sessionIsBusyTryAgainLater"));
      return;
    }
    void onFiles(files);
  };
  return (
    <>
      {menuItems.map(
        ({ key, label, input, ...options }) =>
          input && (
            <input
              key={key}
              ref={input}
              type="file"
              {...options}
              hidden
              aria-label={label}
              onChange={(event) => chooseFiles(event.currentTarget)}
            />
          ),
      )}
      <button
        ref={attachmentButton}
        type="button"
        className="interaction-attach"
        aria-label={t("attachFiles")}
        title={t("attachFiles")}
        aria-disabled={attachDisabled}
        aria-haspopup="menu"
        aria-expanded={attachmentsOpen}
        aria-controls={attachmentsOpen ? attachmentMenuId : undefined}
        onClick={() => {
          if (attachmentsOpen) closeAttachments();
          else openAttachments();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openAttachments();
          }
        }}
      >
        <svg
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
          <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
        </svg>
      </button>
      {recording && format ? (
        <AudioRecorder
          format={format}
          disabled={attachDisabled}
          uploadProgress={uploadProgress}
          onUpload={(file) => onFiles([file], "recording")}
          onClose={() => {
            setRecording(false);
            onError(null);
            attachmentButton.current?.focus();
          }}
        />
      ) : null}
      {attachmentsOpen ? (
        <div
          ref={attachmentMenu}
          id={attachmentMenuId}
          role="menu"
          aria-label={t("attachFiles")}
          className="interaction-attachment-menu"
          onKeyDown={onAttachmentMenuKeyDown}
        >
          {menuItems.map(({ key, label, input }) => (
            <button
              key={key}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={actionsDisabled || !!uploadProgress}
              onClick={() => {
                if (interactionSending) return;
                if (input) input.current?.click();
                else setRecording(true);
                closeAttachments(Boolean(input));
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
