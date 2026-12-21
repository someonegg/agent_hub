import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { InteractionKey, TerminalPreviewSnapshot } from "../../shared/api-contract";

import { type PlainMessageKey, t } from "../i18n";
import { RequestError } from "./RequestError";
import { isNearScrollEnd } from "./scroll-position";

export function TerminalPreview({
  preview,
  previewBusy,
  previewStopped,
  previewError,
  previewErrorDetail,
  previewExpanded,
  contentId,
  actionsDisabled,
  interactionSending = false,
  onSendKeys,
  onRetry,
  onToggle,
}: {
  preview: TerminalPreviewSnapshot | null;
  previewBusy: boolean;
  previewStopped: boolean;
  previewError: string | null;
  previewErrorDetail?: unknown;
  previewExpanded: boolean;
  contentId: string;
  actionsDisabled: boolean;
  interactionSending?: boolean;
  onSendKeys: (keys: readonly InteractionKey[]) => Promise<void>;
  onRetry: () => void;
  onToggle: () => void;
}) {
  useTranslation();
  const [keyError, setKeyError] = useState<unknown>(null);
  const followOutput = useRef(true);
  const scrollOnExpand = useRef(true);
  const previewBody = useRef<HTMLDivElement | null>(null);
  const previewContent = useRef<HTMLPreElement | null>(null);
  const keyGeneration = useRef(0);
  useLayoutEffect(() => {
    const generation = ++keyGeneration.current;
    if (!previewExpanded) setKeyError(null);
    return () => {
      keyGeneration.current = generation + 1;
    };
  }, [previewExpanded]);
  const sendKey = async (key: InteractionKey, source: "control" | "keyboard") => {
    if (actionsDisabled || interactionSending) return;
    if (source === "control") previewBody.current?.focus({ preventScroll: true });
    const generation = keyGeneration.current;
    setKeyError(null);
    try {
      await onSendKeys([key]);
    } catch (error) {
      if (generation === keyGeneration.current) setKeyError(error);
    }
  };
  useLayoutEffect(() => {
    if (!previewExpanded) {
      scrollOnExpand.current = true;
      return;
    }
    if (preview === null) return;
    const content = previewContent.current;
    if (content === null) return;
    if (scrollOnExpand.current || followOutput.current) {
      content.scrollTop = content.scrollHeight;
      scrollOnExpand.current = false;
    }
  }, [preview, previewExpanded]);
  const onPreviewKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      !previewExpanded ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (
      event.key !== "Escape" &&
      event.target instanceof Element &&
      event.target.closest("summary, details, .terminal-preview-notice button")
    )
      return;
    const key = PREVIEW_KEYS[event.key];
    if (!key) return;
    event.preventDefault();
    if (event.key === "Enter" && event.repeat) return;
    void sendKey(key, "keyboard");
  };

  return (
    <section
      hidden={!previewExpanded}
      className="terminal-preview"
      aria-label={t("terminalPreview")}
    >
      <div className="terminal-preview-actions">
        <button
          type="button"
          className="terminal-preview-action terminal-preview-interrupt"
          aria-label={t("interrupt")}
          title={t("interruptWithEsc")}
          aria-disabled={actionsDisabled}
          onClick={() => void sendKey("interrupt", "control")}
        >
          <svg
            width="24"
            height="18"
            viewBox="0 0 24 18"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <rect x="1.25" y="1.75" width="21.5" height="14.5" rx="3" strokeWidth="1.4" />
            <text
              x="12"
              y="12"
              textAnchor="middle"
              fill="currentColor"
              stroke="none"
              fontFamily="var(--mono-font)"
              fontSize="8.5"
              fontWeight="700"
              letterSpacing="0.35"
            >
              ESC
            </text>
          </svg>
        </button>
        <span className="terminal-preview-action-divider" aria-hidden="true" />
        <button
          type="button"
          className="terminal-preview-action terminal-preview-close"
          aria-label={t("collapseTerminalPreview")}
          title={t("collapseTerminalPreview")}
          onClick={onToggle}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4.25 4.25 11.75 11.75M11.75 4.25 4.25 11.75" />
          </svg>
        </button>
      </div>
      {previewExpanded ? (
        <div
          ref={previewBody}
          id={contentId}
          className="terminal-preview-body"
          tabIndex={0}
          onKeyDown={onPreviewKeyDown}
          onClick={(event) => {
            if (
              !(event.target instanceof Element) ||
              !event.target.closest("button, pre, summary, details")
            )
              event.currentTarget.focus();
          }}
        >
          {previewStopped || previewError ? (
            <div className="terminal-preview-notice" role="status">
              <span>{previewStopped ? t("previewUpdatesStopped") : t("reconnecting")}</span>
              {previewStopped ? (
                <button type="button" onClick={onRetry} disabled={previewBusy}>
                  {t("retryPreview")}
                </button>
              ) : null}
              {previewError ? (
                <details>
                  <summary>{t("requestDetails")}</summary>
                  <RequestError error={previewErrorDetail ?? previewError} />
                </details>
              ) : null}
            </div>
          ) : null}
          {keyError ? (
            <div className="terminal-preview-notice" role="alert">
              <RequestError error={keyError} />
              <button
                type="button"
                aria-label={t("dismissTerminalPreviewError")}
                onClick={() => setKeyError(null)}
              >
                ×
              </button>
            </div>
          ) : null}
          {preview?.truncated ? (
            <p className="terminal-preview-notice">
              {t("terminalOutputExceededThePreviewLimitTheBeginningWasOmitted")}
            </p>
          ) : null}
          {preview && preview.content.length > 0 ? (
            <pre
              onScroll={(event) => {
                followOutput.current = isNearScrollEnd(event.currentTarget);
              }}
              ref={previewContent}
              aria-label={t("terminalPreviewContent")}
              tabIndex={0}
            >
              <span key={preview.capturedAt} className="terminal-preview-content">
                {preview.content}
              </span>
            </pre>
          ) : previewStopped || previewError ? null : (
            <p className="terminal-preview-empty">
              {preview === null && previewBusy
                ? t("capturingTerminalPane")
                : preview === null
                  ? t("terminalPreviewUnavailable")
                  : t("theTerminalPaneIsEmpty")}
            </p>
          )}
          <div className="terminal-keypad" role="group" aria-label={t("terminalControls")}>
            {TERMINAL_CONTROL_KEYS.map(({ key, label, glyph }) => (
              <button
                key={key}
                type="button"
                className={`terminal-key terminal-key-${key}`}
                tabIndex={-1}
                aria-label={t(label)}
                aria-disabled={actionsDisabled}
                onClick={() => void sendKey(key, "control")}
              >
                <span aria-hidden="true">{glyph}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
const PREVIEW_KEYS: Readonly<Record<string, InteractionKey | undefined>> = {
  "0": "0",
  "1": "1",
  "2": "2",
  "3": "3",
  "4": "4",
  "5": "5",
  "6": "6",
  "7": "7",
  "8": "8",
  "9": "9",
  " ": "space",
  Escape: "interrupt",
  Enter: "enter",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const TERMINAL_CONTROL_KEYS: ReadonlyArray<{
  readonly key: Extract<InteractionKey, "up" | "down" | "left" | "right" | "enter" | "space">;
  readonly label: PlainMessageKey;
  readonly glyph: string;
}> = [
  { key: "enter", label: "enter", glyph: "Enter" },
  { key: "up", label: "up", glyph: "↑" },
  { key: "space", label: "space", glyph: "Space" },
  { key: "left", label: "left", glyph: "←" },
  { key: "down", label: "down", glyph: "↓" },
  { key: "right", label: "right", glyph: "→" },
];
