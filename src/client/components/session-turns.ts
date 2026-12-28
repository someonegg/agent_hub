import type { TimelineItem } from "../../shared/domain";

import { t } from "../i18n";
import { splitLeadingUploadLines } from "../upload-lines";

export interface SessionTurn {
  readonly index: number;
  readonly number: number;
  readonly anchorId: string;
  readonly startOrdinal: number;
  readonly summary: string;
  readonly messageCount: number;
  readonly timestamp: string | null;
}

const MAX_SUMMARY_LENGTH = 80;
const MAX_EXTRACT_INPUT_LENGTH = 512;

function stripInlineFormatting(text: string): string {
  return text
    .replace(/~~/g, "")
    .replace(/\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*/g, "$1")
    .replace(/(?<!\*)\*([^\s*](?:[^*]*?[^\s*])?)\*(?!\*)/g, "$1")
    .replace(/(?<!\w)_+|_+(?!\w)/g, "");
}

function extractPlainText(
  markdown: string,
  sessionId: string,
  voiceInstructionLabel: string,
): {
  text: string;
  attachmentFallback: string;
} {
  const { uploads, voiceRecording, body } = splitLeadingUploadLines(markdown, sessionId);
  const sample = body.trimStart().slice(0, MAX_EXTRACT_INPUT_LENGTH);
  const blockCleaned = sample
    .replace(/```[\s\S]*?(?:```|$)/g, " [code] ")
    .replace(/!\[([^[\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^[\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[>\-*+]\s+/gm, "");
  const cleaned = blockCleaned
    .split(/`([^`]+)`/)
    .map((part, index) => (index % 2 === 1 ? part : stripInlineFormatting(part)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  const firstUploadLabel = voiceRecording ? voiceInstructionLabel : uploads[0]?.filename;
  const extraCount = voiceRecording ? uploads.length : uploads.length - 1;
  return {
    text: cleaned,
    attachmentFallback: firstUploadLabel
      ? `[${firstUploadLabel}${extraCount > 0 ? ` +${extraCount}` : ""}]`
      : "",
  };
}

function truncateSummary(text: string): string {
  if (text.length <= MAX_SUMMARY_LENGTH) return text;
  let end = MAX_SUMMARY_LENGTH - 1;
  const previous = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

export function buildSessionTurns(
  items: readonly TimelineItem[],
  sessionId: string,
  voiceInstructionLabel = t("voiceInstruction"),
): SessionTurn[] {
  const turns: SessionTurn[] = [];
  let cursor = 0;
  while (cursor < items.length) {
    const first = items[cursor]!;
    if (first.kind !== "message" || first.role !== "user") {
      cursor++;
      continue;
    }

    // Prefer the first nonempty text across the turn, even after upload-only messages.
    const start = cursor;
    let summary = "";
    let fallback = "";
    while (cursor < items.length) {
      const item = items[cursor]!;
      if (item.kind !== "message" || item.role !== "user") break;
      if (!summary) {
        const { text, attachmentFallback } = extractPlainText(
          item.markdown,
          sessionId,
          voiceInstructionLabel,
        );
        summary = truncateSummary(text);
        fallback ||= attachmentFallback;
      }
      cursor++;
    }
    turns.push({
      index: turns.length,
      number: turns.length + 1,
      anchorId: first.id,
      startOrdinal: first.ordinal,
      summary: summary || fallback,
      messageCount: cursor - start,
      timestamp: first.timestamp,
    });
  }
  return turns;
}

export function findTurnIndexByOrdinal(turns: readonly SessionTurn[], ordinal: number): number {
  if (turns.length === 0) return -1;
  let low = 0;
  let high = turns.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (turns[mid]!.startOrdinal <= ordinal) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return Math.max(0, high);
}
