import { type ComponentProps, type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";

import { t } from "../i18n";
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
          {children}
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
