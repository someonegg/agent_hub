import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";

import {
  extractVoiceInstructionEntry,
  isUploadAudio,
  VOICE_INSTRUCTION_TITLE,
} from "../../shared/uploads.js";

export const MAX_PREVIEW_CHARS = 256;
export const MAX_SESSION_TITLE_CHARS = 80;
const MAX_TITLE_HEADING_DEPTH = 64;

export function truncateText(value: string, limit: number): { text: string; truncated: boolean } {
  if (value.length <= limit) return { text: value, truncated: false };
  let end = limit;
  const previous = value.charCodeAt(end - 1);
  const next = value.charCodeAt(end);
  const splitsSurrogatePair =
    previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  if (splitsSurrogatePair) end -= 1;
  return { text: value.slice(0, end), truncated: true };
}

export function normalizeSessionTitle(value: string | null): string | null {
  if (value === null) return null;
  const firstLine = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine === undefined ? null : truncateText(firstLine, MAX_SESSION_TITLE_CHARS).text;
}

export function sessionTitleFromMarkdown(value: string): string | null {
  const tree = fromMarkdown(value);
  const firstNonListIndex = tree.children.findIndex((node) => node.type !== "list");
  if (firstNonListIndex >= 0) {
    const restNodes = tree.children.slice(firstNonListIndex);
    const restOffset = restNodes[0]?.position?.start.offset;
    if (restOffset !== undefined) {
      const lineStart = restOffset === 0 ? 0 : value.lastIndexOf("\n", restOffset - 1) + 1;
      if (isVoiceInstructionBody(value.slice(lineStart))) {
        return VOICE_INSTRUCTION_TITLE;
      }
    }
    if (firstNonListIndex > 0) {
      const restFallback = restOffset === undefined ? null : value.slice(restOffset);
      const restTitle = normalizeSessionTitle(
        firstTitleHeadingInNodes(restNodes, 1) ?? restFallback,
      );
      if (restTitle !== null) return restTitle;
    }
  }
  const heading = firstTitleHeading(tree, 0);
  return normalizeSessionTitle(heading ?? value);
}

function isVoiceInstructionBody(value: string): boolean {
  const entry = extractVoiceInstructionEntry(value);
  if (!entry) return false;
  const match = /^.+\(upload:\s*"(?:[^"\\]|\\.)+",\s*([^)\r\n]+)\)$/.exec(entry);
  return match !== null && isUploadAudio(match[1]!);
}

function firstTitleHeading(node: Nodes, depth: number): string | null {
  if (node.type === "heading" && (node.depth === 1 || node.depth === 2)) {
    const text = toString(node).trim();
    if (text.length > 0) return text;
  }
  if (depth >= MAX_TITLE_HEADING_DEPTH || !("children" in node)) return null;
  return firstTitleHeadingInNodes(node.children, depth + 1);
}

function firstTitleHeadingInNodes(nodes: readonly Nodes[], depth: number): string | null {
  for (const child of nodes) {
    const heading = firstTitleHeading(child, depth);
    if (heading !== null) return heading;
  }
  return null;
}
