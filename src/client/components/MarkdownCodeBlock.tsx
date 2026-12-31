import { type ComponentProps, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { t } from "../i18n";
import { canHighlightCode, highlightCode, highlightCodeSync } from "../markdown-code-highlight";
import { CheckIcon, CopyIcon } from "./CopyIcon";
import { useCopyFeedback } from "./use-copy-feedback";

export function MarkdownCodeBlock({
  children,
  code,
  language,
  preProps,
}: {
  children: ReactNode;
  code?: string;
  language?: string | null;
  preProps: ComponentProps<"pre">;
}) {
  useTranslation();
  const { feedback, copy } = useCopyFeedback();
  const preRef = useRef<HTMLPreElement>(null);
  const resolvedLanguage = useMemo(
    () => (code !== undefined ? canHighlightCode(code, language) : null),
    [code, language],
  );
  const syncHighlighted = useMemo(
    () =>
      code !== undefined && resolvedLanguage ? highlightCodeSync(code, resolvedLanguage) : null,
    [code, resolvedLanguage],
  );
  const [asyncResult, setAsyncResult] = useState<{
    readonly code: string;
    readonly language: string;
    readonly html: string;
  } | null>(null);

  useEffect(() => {
    if (code === undefined || !resolvedLanguage || syncHighlighted !== null) return;
    const controller = new AbortController();
    void highlightCode(code, resolvedLanguage, controller.signal).then((html) => {
      if (controller.signal.aborted || html === null) return;
      setAsyncResult({ code, language: resolvedLanguage, html });
    });
    return () => controller.abort();
  }, [code, resolvedLanguage, syncHighlighted]);

  const highlightedHtml =
    syncHighlighted ??
    (asyncResult && asyncResult.code === code && asyncResult.language === resolvedLanguage
      ? asyncResult.html
      : null);

  function handleCopy() {
    copy(code ?? (preRef.current?.textContent ?? "").replace(/\n$/, ""));
  }

  return (
    <div className="markdown-code-block">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">{language ?? ""}</span>
        <div className="markdown-code-actions">
          <MarkdownCodeCopy feedback={feedback} onCopy={handleCopy} />
        </div>
      </div>
      <div
        className="markdown-scroll-region markdown-scroll-code"
        role="region"
        aria-label={t("scrollableCodeBlock")}
        tabIndex={0}
      >
        <pre {...preProps} ref={preRef}>
          {highlightedHtml !== null && resolvedLanguage ? (
            <code
              className={`hljs language-${resolvedLanguage}`}
              dangerouslySetInnerHTML={{ __html: highlightedHtml }}
            />
          ) : (
            children
          )}
        </pre>
      </div>
    </div>
  );
}

export function MarkdownCodeCopy({
  feedback,
  onCopy,
}: {
  feedback: ReturnType<typeof useCopyFeedback>["feedback"];
  onCopy: () => void;
}) {
  const copyLabel = t("copyCode");
  return (
    <>
      <span className="markdown-code-feedback" role="status">
        {feedback ? t(feedback) : null}
      </span>
      <button
        type="button"
        className="markdown-code-copy"
        aria-label={copyLabel}
        title={copyLabel}
        onClick={onCopy}
      >
        {feedback === "copied" ? <CheckIcon /> : <CopyIcon />}
      </button>
    </>
  );
}
