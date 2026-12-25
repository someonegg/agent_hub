import "../styles/uploads.css";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  isUploadAudio,
  supportsUploadThumbnail,
  type UploadAttachment,
} from "../../shared/uploads";

import { api } from "../api/client";
import { formatDate, formatNumber, t } from "../i18n";
import { LocalizedError } from "../i18n/localized-error";
import { nodePagePath } from "../node-path";
import { RequestError } from "./RequestError";

function targetUploadId(hash: string): string | null {
  if (!hash.startsWith("#upload-")) return null;
  try {
    return decodeURIComponent(hash.slice("#upload-".length)) || null;
  } catch {
    return null;
  }
}

export function UploadsPage({ sessionId }: { sessionId: string }) {
  const { i18n } = useTranslation();
  useEffect(() => {
    document.title = t("uploadHistoryAhub");
  }, [i18n.resolvedLanguage]);
  const [items, setItems] = useState<UploadAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const [targetedId, setTargetedId] = useState<string | null>(() =>
    targetUploadId(window.location.hash),
  );
  const scrolledTarget = useRef<string | null>(null);
  useEffect(() => {
    const updateTarget = () => {
      scrolledTarget.current = null;
      setTargetedId(targetUploadId(window.location.hash));
    };
    window.addEventListener("hashchange", updateTarget);
    return () => window.removeEventListener("hashchange", updateTarget);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    scrolledTarget.current = null;
    setLoading(true);
    setError(null);
    api
      .uploads(sessionId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setItems(result.items);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason : new LocalizedError("unableToLoadUploads"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [sessionId, retry]);
  useEffect(() => {
    if (loading || !targetedId || scrolledTarget.current === targetedId) return;
    const element = document.getElementById(`upload-${targetedId}`);
    if (!element) return;
    scrolledTarget.current = targetedId;
    element.scrollIntoView?.({ block: "center" });
    element.focus?.({ preventScroll: true });
  }, [loading, items, targetedId]);
  return (
    <main className="uploads-page">
      <h1>{t("uploadHistory")}</h1>
      <p>{t("allSuccessfulUploadsAreRetainedIncludingFilesRemovedFromDrafts")}</p>
      {items.map((item) => (
        <UploadEntry
          key={item.id}
          item={item}
          targeted={item.id === targetedId}
          onDeleted={() => {
            setItems((current) => current.filter((entry) => entry.id !== item.id));
          }}
        />
      ))}
      {loading ? <p role="status">{t("loadingUploads")}</p> : null}
      {!!error ? (
        <div role="alert">
          <p>
            <RequestError error={error} />
          </p>
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            {t("retry")}
          </button>
        </div>
      ) : null}
      {!loading && !error && !items.length ? <p>{t("noUploadsYet")}</p> : null}
    </main>
  );
}
function UploadEntry({
  item,
  targeted,
  onDeleted,
}: {
  item: UploadAttachment;
  targeted: boolean;
  onDeleted: () => void;
}) {
  useTranslation();
  const [audioBroken, setAudioBroken] = useState(false);
  const [thumbnailBroken, setThumbnailBroken] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    controller.current = new AbortController();
    return () => controller.current?.abort();
  }, []);
  const deleteUpload = () => {
    setBusy(true);
    setError(null);
    api
      .deleteUpload(item.sessionId, item.id, controller.current!.signal)
      .then(() => {
        if (!controller.current!.signal.aborted) onDeleted();
      })
      .catch((reason) => {
        if (!controller.current!.signal.aborted)
          setError(reason instanceof Error ? reason : new LocalizedError("deleteFailed"));
      })
      .finally(() => {
        if (!controller.current!.signal.aborted) setBusy(false);
      });
  };
  const attachmentUrl = nodePagePath(
    `/uploads/${encodeURIComponent(item.sessionId)}/${encodeURIComponent(item.id)}`,
  );
  const previewHref = `${attachmentUrl}/view`;
  const inlineUrl = `${attachmentUrl}?inline=1`;
  const showThumbnail = supportsUploadThumbnail(item.type) && !thumbnailBroken;
  return (
    <article
      id={`upload-${item.id}`}
      tabIndex={targeted ? -1 : undefined}
      aria-current={targeted ? "location" : undefined}
      className={`upload-entry${targeted ? " upload-entry-targeted" : ""}`}
    >
      <a href={previewHref} target="_blank" rel="noreferrer">
        <strong>{item.filename}</strong>
      </a>
      <p>
        {t("uploadBytes", { size: formatNumber(item.size) })} ·{" "}
        <time dateTime={item.uploadedAt}>
          {formatDate(new Date(item.uploadedAt), { dateStyle: "short", timeStyle: "medium" })}
        </time>
      </p>
      {isUploadAudio(item.type) && !audioBroken ? (
        <audio
          aria-label={item.filename}
          controls
          preload="none"
          src={inlineUrl}
          onError={() => setAudioBroken(true)}
        />
      ) : null}
      {showThumbnail ? (
        <a
          className="upload-preview"
          href={previewHref}
          target="_blank"
          rel="noreferrer"
          aria-label={t("previewFile", { filename: item.filename })}
        >
          <img
            src={`${attachmentUrl}/thumbnail`}
            alt={item.filename}
            loading="lazy"
            decoding="async"
            onError={() => setThumbnailBroken(true)}
          />
        </a>
      ) : null}
      {audioBroken ? <p>{t("previewUnavailableDownloadTheFileBelow")}</p> : null}
      <div className="upload-actions">
        <a href={attachmentUrl} download={item.filename}>
          {t("download")}
        </a>
        {!confirming ? (
          <button type="button" onClick={() => setConfirming(true)}>
            {t("delete")}
          </button>
        ) : (
          <>
            <p>{t("deleteThisFile")}</p>
            <button type="button" disabled={busy} onClick={deleteUpload}>
              {busy ? t("deleting") : t("confirmDelete")}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)}>
              {t("cancel")}
            </button>
          </>
        )}
      </div>
      {!!error ? (
        <p role="alert">
          <RequestError error={error} />
        </p>
      ) : null}
    </article>
  );
}
