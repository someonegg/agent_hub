import type { ComponentProps, ReactNode } from "react";
import { memo, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { defaultUrlTransform, type ExtraProps } from "react-markdown";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { defaultHandlers, type Handlers } from "mdast-util-to-hast";
import { toString } from "mdast-util-to-string";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmStrikethroughCjkFriendly } from "micromark-extension-cjk-friendly-gfm-strikethrough";
import { gfm } from "micromark-extension-gfm";
import rehypeKatex from "rehype-katex";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough/parseOnly";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import type { MessageItem as Message } from "../../shared/domain";
import { isUploadAudio, supportsUploadThumbnail } from "../../shared/uploads";
import { isSafeHostedPath } from "../../shared/workspace-path";

import { t } from "../i18n";
import { remarkSingleDollarMath } from "../markdown-math";
import { nodePagePath } from "../node-path";
import {
  type ParsedUploadEntry,
  type ParsedUploadLine,
  splitLeadingUploadLines,
} from "../upload-lines";
import { EventTime } from "./EventTime";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";
import { MarkdownLinkAddress } from "./MarkdownLinkAddress";
import { MarkdownMermaidBlock } from "./MarkdownMermaidBlock";

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const LINE_BREAK_HTML = /^<br\s*\/?>$/i;
const STRIKETHROUGH_OPTIONS = { singleTilde: false };
const REMARK_PLUGINS: ComponentProps<typeof ReactMarkdown>["remarkPlugins"] = [
  [remarkGfm, STRIKETHROUGH_OPTIONS],
  remarkCjkFriendly,
  [remarkCjkFriendlyGfmStrikethrough, STRIKETHROUGH_OPTIONS],
  [remarkMath, { singleDollarTextMath: false }],
  remarkSingleDollarMath,
];
const REHYPE_PLUGINS = [rehypeKatex];
const PREVIEW_PARSE_OPTIONS = {
  extensions: [
    gfm(STRIKETHROUGH_OPTIONS),
    cjkFriendlyExtension(),
    gfmStrikethroughCjkFriendly(STRIKETHROUGH_OPTIONS),
  ],
  mdastExtensions: [gfmFromMarkdown()],
};
// Keep the parsed destination available after ReactMarkdown filters and encodes hrefs.
const linkTargets = new WeakMap<NonNullable<ExtraProps["node"]>, { url: string; label: string }>();
const codeBlocks = new WeakMap<
  NonNullable<ExtraProps["node"]>,
  { code: string; language: string | null }
>();
const MARKDOWN_HANDLERS = {
  code(...[state, node]: Parameters<typeof defaultHandlers.code>) {
    const result = defaultHandlers.code(state, node);
    codeBlocks.set(result, { code: node.value, language: node.lang?.trim() || null });
    return result;
  },
  html(...[state, node]: Parameters<typeof defaultHandlers.html>) {
    if (LINE_BREAK_HTML.test(node.value.trim())) {
      const result = { type: "element" as const, tagName: "br", properties: {}, children: [] };
      state.patch(node, result);
      return result;
    }
    return defaultHandlers.html(state, node);
  },
  link(...[state, node]: Parameters<typeof defaultHandlers.link>) {
    const result = defaultHandlers.link(state, node);
    linkTargets.set(result, { url: node.url, label: toString(node) });
    return result;
  },
  linkReference(...[state, node]: Parameters<typeof defaultHandlers.linkReference>) {
    const result = defaultHandlers.linkReference(state, node);
    const definition = state.definitionById.get(node.identifier.toUpperCase());
    if (definition && !Array.isArray(result) && result.type === "element") {
      linkTargets.set(result, { url: definition.url, label: toString(node) });
    }
    return result;
  },
} satisfies Handlers;
const MARKDOWN_COMPONENTS = {
  a: ({ href, children, node }: ComponentProps<"a"> & ExtraProps) => {
    if (href) {
      const targetHref = /^\/(?:web|diffs|files)\//.test(href) ? nodePagePath(href) : href;
      return (
        <a href={targetHref} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    }
    const target = node && linkTargets.get(node);
    if (!target?.url) return <span>{children}</span>;
    return (
      <MarkdownLinkAddress label={target.label} url={target.url}>
        {children}
      </MarkdownLinkAddress>
    );
  },
  img: ({ alt }: ComponentProps<"img">) => (
    <span className="image-placeholder">{t("omittedImage", { alt: alt ? `: ${alt}` : "" })}</span>
  ),
  table: ({ node: _node, children, ...props }: ComponentProps<"table"> & ExtraProps) => (
    <MarkdownScrollRegion label={t("scrollableTable")} kind="table">
      <table {...props}>{children}</table>
    </MarkdownScrollRegion>
  ),
  pre: ({ node, children, ...props }: ComponentProps<"pre"> & ExtraProps) => {
    const info = node && codeBlocks.get(node);
    if (info?.language?.toLowerCase() === "mermaid") {
      return (
        <MarkdownMermaidBlock code={info.code} preProps={props}>
          {children}
        </MarkdownMermaidBlock>
      );
    }
    return (
      <MarkdownCodeBlock code={info?.code} language={info?.language} preProps={props}>
        {children}
      </MarkdownCodeBlock>
    );
  },
  span: ({ node: _node, className, children, ...props }: ComponentProps<"span"> & ExtraProps) => {
    if (className?.split(" ").includes("katex-display")) {
      return (
        <MarkdownScrollRegion label={t("scrollableMathFormula")} kind="math">
          <span className={className} {...props}>
            {children}
          </span>
        </MarkdownScrollRegion>
      );
    }
    return (
      <span className={className} {...props}>
        {children}
      </span>
    );
  },
};

function MarkdownScrollRegion({
  children,
  kind,
  label,
}: {
  children: ReactNode;
  kind: "math" | "table";
  label: string;
}) {
  return (
    <div
      className={`markdown-scroll-region markdown-scroll-${kind}`}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

export function safeUrlTransform(url: string): string {
  if (isSafeHostedPath(url)) return url;
  try {
    const parsed = new URL(url);
    return SAFE_PROTOCOLS.has(parsed.protocol) ? defaultUrlTransform(url) : "";
  } catch {
    return "";
  }
}

interface MessageItemProps {
  item: Message;
  sessionId?: string;
  preview?: boolean;
  planOpen?: boolean;
  onTogglePlan?: (id: string) => void;
}

export const MessageItem = memo(function MessageItem({
  item,
  sessionId,
  preview = false,
  planOpen,
  onTogglePlan,
}: MessageItemProps) {
  useTranslation();
  const itemType = item.itemType === null ? "" : ` · ${item.itemType}`;
  const { uploads, voiceRecording, body } = useMemo(
    () =>
      item.role === "user" && sessionId
        ? splitLeadingUploadLines(item.markdown, sessionId)
        : { uploads: [], voiceRecording: null, body: item.markdown },
    [item.markdown, item.role, sessionId],
  );
  if (isPlan(item))
    return <PlanMessage item={item} planOpen={planOpen} onTogglePlan={onTogglePlan} />;
  return (
    <article
      className={`message-body ${item.role === "user" ? "user-message" : "assistant-message"}`}
    >
      <p className="event-label">
        {messageLabel(item)}
        {voiceRecording ? ` · ${t("voiceInstruction")}` : null}
        {preview ? ` · ${t("messagePreview")}` : null}
        {itemType}
        <EventTime timestamp={item.timestamp} />
      </p>
      <div className="message-content">
        {(voiceRecording || uploads.length) && sessionId ? (
          <MessageUploads sessionId={sessionId} uploads={uploads} voiceRecording={voiceRecording} />
        ) : null}
        {body ? <MarkdownContent markdown={body} /> : null}
      </div>
    </article>
  );
});

function MessageUploads({
  sessionId,
  uploads,
  voiceRecording,
}: {
  sessionId: string;
  voiceRecording: ParsedUploadEntry | null;
  uploads: readonly ParsedUploadLine[];
}) {
  return (
    <>
      {voiceRecording ? (
        <div
          className="message-upload-item voice-recording"
          key={`${sessionId}:${voiceRecording.id}`}
        >
          <MessageUploadItem sessionId={sessionId} upload={voiceRecording} isVoiceRecording />
        </div>
      ) : null}
      {uploads.length ? (
        <ol className="message-uploads">
          {uploads.map((upload) => (
            <li className="message-upload-item" key={`${upload.ordinal}:${sessionId}:${upload.id}`}>
              <MessageUploadItem sessionId={sessionId} upload={upload} />
            </li>
          ))}
        </ol>
      ) : null}
    </>
  );
}

function MessageUploadItem({
  sessionId,
  upload,
  isVoiceRecording,
}: {
  sessionId: string;
  upload: ParsedUploadEntry;
  isVoiceRecording?: boolean;
}) {
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const attachmentUrl = nodePagePath(
    `/uploads/${encodeURIComponent(sessionId)}/${encodeURIComponent(upload.id)}`,
  );
  const previewHref = `${attachmentUrl}/view`;
  const thumbnailUrl = `${attachmentUrl}/thumbnail`;
  const audioUrl = `${attachmentUrl}?inline=1`;
  const showAudio = isUploadAudio(upload.type) && failedPreviewUrl !== audioUrl;
  const showLink = !isVoiceRecording || !showAudio;
  const showThumbnail = supportsUploadThumbnail(upload.type) && failedPreviewUrl !== thumbnailUrl;
  const label = isVoiceRecording ? t("voiceInstruction") : upload.filename;
  return (
    <>
      {showLink ? (
        <a
          className="message-upload-link"
          href={previewHref}
          target="_blank"
          rel="noreferrer"
          aria-label={label}
        >
          <span className="message-upload-name">{label}</span>
          {showThumbnail ? (
            <img
              className="message-upload-thumbnail"
              src={thumbnailUrl}
              alt={label}
              loading="lazy"
              decoding="async"
              onError={() => setFailedPreviewUrl(thumbnailUrl)}
            />
          ) : null}
        </a>
      ) : null}
      {showAudio ? (
        <audio
          aria-label={label}
          controls
          preload="none"
          src={audioUrl}
          onError={() => setFailedPreviewUrl(audioUrl)}
        />
      ) : null}
    </>
  );
}

function PlanMessage({ item, planOpen, onTogglePlan }: MessageItemProps) {
  useTranslation();
  const [localOpen, setLocalOpen] = useState(false);
  const open = planOpen ?? localOpen;
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const contentId = useId();
  const preview = useMemo(() => (open ? null : planPreview(item.markdown)), [item.markdown, open]);
  return (
    <article className="message-body assistant-message plan-message">
      <button
        type="button"
        className="plan-toggle"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => {
          setMounted(true);
          if (onTogglePlan) onTogglePlan(item.id);
          else setLocalOpen((value) => !value);
        }}
      >
        <span className="event-label">
          {t("assistantResponsePlan")}
          <EventTime timestamp={item.timestamp} />
        </span>
        <span className="plan-toggle-action">
          {open ? t("hide") : t("show")}
          <span className="plan-toggle-mark" aria-hidden="true">
            ›
          </span>
        </span>
      </button>
      {open ? null : (
        <p className="plan-preview message-content">{preview || t("planContentUnavailable")}</p>
      )}
      {mounted ? (
        <div className="plan-content message-content" id={contentId} hidden={!open}>
          <MarkdownContent markdown={item.markdown} />
        </div>
      ) : null}
    </article>
  );
}

export const MarkdownContent = memo(function MarkdownContent({ markdown }: { markdown: string }) {
  useTranslation();
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      remarkRehypeOptions={{ handlers: MARKDOWN_HANDLERS }}
      rehypePlugins={REHYPE_PLUGINS}
      skipHtml
      urlTransform={safeUrlTransform}
      components={MARKDOWN_COMPONENTS}
    >
      {markdown}
    </ReactMarkdown>
  );
});

function messageLabel(item: Message): string {
  if (item.role === "user") return t("user");
  if (item.phase === "update") return t("assistantUpdate");
  if (item.phase === "response") return t("assistantResponse");
  return t("assistant");
}

export function isPlan(item: Message): boolean {
  return item.role === "assistant" && item.phase === "response" && item.itemType === "plan";
}

function parsePlanPreview(markdown: string): string {
  try {
    const root = fromMarkdown(markdown, PREVIEW_PARSE_OPTIONS);
    return root.children
      .flatMap((node) =>
        node.type === "list"
          ? node.children.map((item) => toString(item))
          : node.type === "table"
            ? node.children.map((row) => row.children.map((cell) => toString(cell)).join(" · "))
            : [toString(node)],
      )
      .map((block) =>
        block
          .replaceAll(/<\/?proposed_plan>/gi, "")
          .replaceAll(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .join("\n");
  } catch {
    return markdown
      .replaceAll(/<\/?proposed_plan>/gi, "")
      .replaceAll(/\s+/g, " ")
      .trim();
  }
}

export function planPreview(markdown: string): string {
  const source: string[] = [];
  for (const point of markdown) {
    source.push(point);
    if (source.length > 2000) break;
  }
  const text = Array.from(parsePlanPreview(source.slice(0, 2000).join("")));
  const truncated = source.length > 2000 || text.length > 320;
  return text.slice(0, truncated ? 319 : 320).join("") + (truncated ? "…" : "");
}
