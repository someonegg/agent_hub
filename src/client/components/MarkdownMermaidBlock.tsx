import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { t } from "../i18n";
import { renderMermaidDiagram } from "../markdown-mermaid";
import { usePreferences } from "../state/preferences";
import { MarkdownCodeCopy } from "./MarkdownCodeBlock";
import { useCopyFeedback } from "./use-copy-feedback";

const ZOOM_LEVELS = [1, 1.5, 2, 3, 4] as const;

type RenderResult =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "error" };

type ZoomState = { readonly index: number; readonly baseWidth: number };

export function MarkdownMermaidBlock({
  children,
  code,
  preProps,
}: {
  children: ReactNode;
  code: string;
  preProps: ComponentProps<"pre">;
}) {
  useTranslation();
  const { theme } = usePreferences();
  const [view, setView] = useState<"diagram" | "code">("diagram");
  const [zoom, setZoom] = useState<ZoomState | null>(null);
  const [renderState, setRenderState] = useState<RenderResult>({ status: "loading" });
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const { feedback, copy } = useCopyFeedback();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function finish(result: RenderResult) {
      if (signal.aborted) return;
      setZoom(null);
      setRenderState(result);
    }

    const trimmed = code.trim();
    if (!trimmed) {
      finish({ status: "error" });
      return;
    }
    void renderMermaidDiagram(trimmed, theme, signal).then(
      (svg) => finish({ status: "ready", svg }),
      () => finish({ status: "error" }),
    );
    return () => controller.abort();
  }, [code, theme]);

  useEffect(() => {
    if (renderState.status !== "ready") {
      setBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(
      new Blob([renderState.svg], { type: "image/svg+xml;charset=utf-8" }),
    );
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [renderState]);

  const showDiagram = view === "diagram" && renderState.status === "ready" && blobUrl !== null;
  const zoomIndex = zoom?.index ?? 0;
  const zoomScale = ZOOM_LEVELS[zoomIndex];

  function zoomIn() {
    if (zoomIndex >= ZOOM_LEVELS.length - 1) return;
    const img = imgRef.current;
    const baseWidth =
      zoom?.baseWidth ?? (img?.getBoundingClientRect().width || img?.naturalWidth || 0);
    if (baseWidth <= 0) return;
    setZoom((current) => ({
      index: Math.min(ZOOM_LEVELS.length - 1, (current?.index ?? 0) + 1),
      baseWidth: current?.baseWidth ?? baseWidth,
    }));
  }

  function zoomOut() {
    setZoom((current) =>
      current && current.index > 1 ? { ...current, index: current.index - 1 } : null,
    );
  }

  function resetZoom() {
    setZoom(null);
  }

  const zoomedStyle = zoom ? { width: `${Math.round(zoom.baseWidth * zoomScale)}px` } : undefined;

  return (
    <div className="markdown-code-block markdown-mermaid-block">
      <div className="markdown-code-header">
        <div className="markdown-code-title">
          <span className="markdown-code-lang">mermaid</span>
          {renderState.status === "ready" ? (
            <button
              type="button"
              className="markdown-code-toggle"
              data-view={view}
              onClick={() => setView((current) => (current === "diagram" ? "code" : "diagram"))}
            >
              {view === "diagram" ? t("showMermaidCode") : t("showMermaidDiagram")}
            </button>
          ) : null}
        </div>
        <div className="markdown-code-actions">
          {showDiagram ? (
            <div className="markdown-mermaid-zoom">
              <button
                type="button"
                className="markdown-code-toggle markdown-mermaid-zoom-btn"
                aria-label={t("zoomOut")}
                title={t("zoomOut")}
                disabled={zoomIndex === 0}
                onClick={zoomOut}
              >
                −
              </button>
              <button
                type="button"
                className="markdown-code-toggle markdown-mermaid-zoom-reset"
                aria-label={t("resetZoom")}
                title={t("resetZoom")}
                disabled={zoomIndex === 0}
                onClick={resetZoom}
              >
                {`${Math.round(zoomScale * 100)}%`}
              </button>
              <button
                type="button"
                className="markdown-code-toggle markdown-mermaid-zoom-btn"
                aria-label={t("zoomIn")}
                title={t("zoomIn")}
                disabled={zoomIndex === ZOOM_LEVELS.length - 1}
                onClick={zoomIn}
              >
                +
              </button>
            </div>
          ) : (
            <>
              {renderState.status === "error" ? (
                <span className="markdown-mermaid-status">{t("mermaidRenderFailed")}</span>
              ) : null}
              <MarkdownCodeCopy feedback={feedback} onCopy={() => copy(code)} />
            </>
          )}
        </div>
      </div>
      {showDiagram ? (
        <div
          className="markdown-scroll-region markdown-scroll-diagram"
          role="region"
          aria-label={t("scrollableDiagram")}
          tabIndex={0}
        >
          <img
            ref={imgRef}
            className={zoomedStyle ? "markdown-mermaid-image is-zoomed" : "markdown-mermaid-image"}
            src={blobUrl}
            alt={t("mermaidDiagram")}
            style={zoomedStyle}
            onError={() => {
              resetZoom();
              setRenderState({ status: "error" });
            }}
          />
        </div>
      ) : (
        <div
          className="markdown-scroll-region markdown-scroll-code"
          role="region"
          aria-label={t("scrollableCodeBlock")}
          tabIndex={0}
        >
          <pre {...preProps}>{children}</pre>
        </div>
      )}
    </div>
  );
}
