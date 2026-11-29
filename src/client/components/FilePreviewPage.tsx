import "../styles/file-preview.css";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { FilePreviewResponse } from "../../shared/api-contract";

import { api, ApiClientError } from "../api/client";
import { copyText } from "../copy-text";
import type { PlainMessageKey } from "../i18n";
import { t } from "../i18n";
import { downloadLinkProps } from "../ios-standalone";
import { localPagePath, nodePagePath } from "../node-path";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";
import { MarkdownContent } from "./MessageItem";

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatJson(content: string): string {
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content;
  }
}

function renderPreviewBody(
  entry: FilePreviewResponse,
  formattedCode: string,
  fileMeta: ReactNode,
  fileActions: ReactNode,
): ReactNode {
  if (entry.preview === null) {
    return (
      <div className="file-preview-fallback">
        {fileMeta}
        <p className="file-preview-fallback-note">{t("previewUnavailableDownloadTheFileBelow")}</p>
        {fileActions}
      </div>
    );
  }
  if (entry.preview === "markdown") {
    return (
      <div className="message-content">
        <MarkdownContent markdown={entry.content} />
      </div>
    );
  }
  return (
    <MarkdownCodeBlock
      code={formattedCode}
      language={entry.preview === "json" ? "json" : null}
      preProps={{}}
    >
      <code>{formattedCode}</code>
    </MarkdownCodeBlock>
  );
}

export function FilePreviewPage() {
  const { i18n } = useTranslation();
  const [entry, setEntry] = useState<FilePreviewResponse | null>(null);
  const [error, setError] = useState<PlainMessageKey | "">("");
  const [copyState, setCopyState] = useState<"copied" | "failed" | null>(null);
  const mounted = useRef(true);
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const match = /^\/files\/([a-f0-9-]{36})\/view$/.exec(localPagePath());
    if (!match) {
      setError("fileNotFoundOrAlreadyCleanedUp");
      return;
    }
    const controller = new AbortController();
    api
      .filePreview(match[1], controller.signal)
      .then(setEntry)
      .catch((caught: Error) => {
        if (caught.name !== "AbortError") {
          setError(
            caught instanceof ApiClientError && caught.status === 404
              ? "fileNotFoundOrAlreadyCleanedUp"
              : "unableToLoadFile",
          );
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    document.title = entry?.title ?? t("filePreview");
  }, [entry?.title, i18n.resolvedLanguage]);

  const formattedCode = useMemo(() => {
    if (!entry || entry.preview === null || entry.preview === "markdown") return "";
    return entry.preview === "json" ? formatJson(entry.content) : entry.content;
  }, [entry]);

  const downloadHref = entry ? nodePagePath(entry.downloadUrl) : "";

  async function handleCopyLink() {
    if (!downloadHref) return;
    window.clearTimeout(copyTimer.current);
    const copied = await copyText(window.location.origin + downloadHref);
    if (!mounted.current) return;
    setCopyState(copied ? "copied" : "failed");
    if (copied) {
      copyTimer.current = window.setTimeout(() => setCopyState(null), 2_000);
    }
  }

  let content: ReactNode;
  if (error) {
    content = <p role="alert">{t(error)}</p>;
  } else if (!entry) {
    content = <p>{t("loadingFile")}</p>;
  } else {
    const fileActions = (
      <div className="file-preview-actions">
        <a className="file-preview-download" {...downloadLinkProps(downloadHref, entry.filename)}>
          {t("download")}
        </a>
        <button type="button" className="file-preview-copy" onClick={() => void handleCopyLink()}>
          {t(copyState === "copied" ? "copied" : "copyLink")}
        </button>
      </div>
    );
    const fileMeta = (
      <p className="file-preview-meta">
        <span>{entry.filename}</span>
        <span aria-hidden="true">·</span>
        <span>{formatBytes(entry.size)}</span>
      </p>
    );
    content = (
      <>
        <header className="file-preview-heading">
          <div className="file-preview-heading-main">
            <h1>{entry.title}</h1>
            {entry.preview !== null ? fileMeta : null}
          </div>
          {entry.preview !== null ? fileActions : null}
        </header>
        {copyState === "failed" ? <p role="alert">{t("couldNotCopyLink")}</p> : null}
        <section className="file-preview-body">
          {renderPreviewBody(entry, formattedCode, fileMeta, fileActions)}
        </section>
      </>
    );
  }

  return <main className="file-preview-page">{content}</main>;
}
