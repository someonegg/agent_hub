import { useEffect, useRef, useState } from "react";

import type { TerminalPreviewSnapshot } from "../../shared/api-contract";

import { connectTerminalPreview } from "../api/terminal-preview";
import { LocalizedError } from "../i18n/localized-error";
import { INITIAL_RETRY_MS, nextRetryMs, retryDelayMs } from "./retry-policy";
import { applyPreview } from "./terminal-preview-patch";

export function useTerminalPreview(sessionId: string, autoExpandKey: string | null = null) {
  const autoExpanded = useRef<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<TerminalPreviewSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [errorDetail, setErrorDetail] = useState<Error | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    if (autoExpandKey === null || autoExpanded.current === autoExpandKey) return;
    autoExpanded.current = autoExpandKey;
    setExpanded(true);
  }, [autoExpandKey]);
  useEffect(() => {
    const visibility = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);
  useEffect(() => {
    if (!expanded) {
      setBusy(false);
      setStopped(false);
      setError(null);
      return;
    }
    if (!visible) return;
    let disposed = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let close: (() => void) | undefined;
    let retry = INITIAL_RETRY_MS;
    const connect = () => {
      if (disposed) return;
      const current = ++generation;
      let confirmed: TerminalPreviewSnapshot | null = null;
      setBusy(true);
      setStopped(false);
      const failed = (message: string, retryable: boolean, detail?: Error) => {
        if (disposed || generation !== current) return;
        ++generation;
        setBusy(retryable);
        setErrorDetail(detail ?? new Error(message));
        setError(message);
        setStopped(!retryable);
        if (retryable) {
          timer = setTimeout(connect, retryDelayMs(retry));
          retry = nextRetryMs(retry);
        }
      };
      try {
        close = connectTerminalPreview(sessionId, {
          frame(next) {
            if (disposed || generation !== current) return true;
            const applied = applyPreview(confirmed, next);
            if (!applied) return false;
            confirmed = applied;
            setPreview(applied);
            setStopped(false);
            setBusy(false);
            setError(null);
            retry = INITIAL_RETRY_MS;
            return true;
          },
          failed,
        });
      } catch {
        const error = new LocalizedError("terminalPreviewConnectionFailed");
        failed(error.message, true, error);
      }
    };
    connect();
    return () => {
      disposed = true;
      ++generation;
      close?.();
      clearTimeout(timer);
      setBusy(false);
    };
  }, [sessionId, expanded, visible, retryKey]);
  return {
    preview,
    previewBusy: busy,
    previewStopped: stopped,
    onRetryPreview: () => {
      if (expanded && visible && !busy) setRetryKey((value) => value + 1);
    },
    previewError: error,
    previewErrorDetail: error === null ? null : errorDetail,
    previewExpanded: expanded,
    onExpandPreview: () => setExpanded(true),
    onTogglePreview: () => setExpanded((value) => !value),
  };
}
