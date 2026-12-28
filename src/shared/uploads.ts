import { UUID_V4_PATTERN, UUID_V4_SOURCE } from "./workspace-path.js";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_ID_SOURCE = UUID_V4_SOURCE;
export const UPLOAD_EXTENSION_SOURCE = "(?:\\.[a-zA-Z0-9]{1,16})?";
export const VOICE_INSTRUCTION_PROMPT_PREFIX =
  "Use your built-in audio capability to read the voice instruction at ";
export const VOICE_INSTRUCTION_PROMPT_SUFFIX =
  " and follow the user's instructions. If you cannot read audio directly, transcribe it if possible or let the user know.";
export const VOICE_INSTRUCTION_TITLE = "Voice instruction";

const AUDIO_EXTENSION_MIME_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
  ".webm": "audio/webm",
  ".opus": "audio/opus",
};

function formatInlineCode(value: string): string {
  let maxRun = 0;
  for (const match of value.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  const needsPadding =
    value.startsWith("`") ||
    value.endsWith("`") ||
    (value.startsWith(" ") && value.endsWith(" ") && value.trim().length > 0);
  return needsPadding ? `${fence} ${value} ${fence}` : `${fence}${value}${fence}`;
}

function parseInlineCode(input: string): string | null {
  const open = /^(`+)/.exec(input)?.[1];
  if (!open || !input.endsWith(open) || input.length <= open.length * 2) return null;
  const inner = input.slice(open.length, -open.length);
  if (inner.startsWith("`") || inner.endsWith("`")) return null;
  for (const match of inner.matchAll(/`+/g)) {
    if (match[0].length === open.length) return null;
  }
  const content =
    inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim().length > 0
      ? inner.slice(1, -1)
      : inner;
  if (!content || /[\r\n\u2028\u2029]/.test(content)) return null;
  return content;
}

export function formatVoiceInstruction(path: string): string {
  return `${VOICE_INSTRUCTION_PROMPT_PREFIX}${formatInlineCode(path)}${VOICE_INSTRUCTION_PROMPT_SUFFIX}`;
}

export function extractVoiceInstructionPath(body: string): string | null {
  const trimmedEnd = body.trimEnd();
  if (
    !trimmedEnd.startsWith(VOICE_INSTRUCTION_PROMPT_PREFIX) ||
    !trimmedEnd.endsWith(VOICE_INSTRUCTION_PROMPT_SUFFIX)
  ) {
    return null;
  }
  const codeSpan = trimmedEnd.slice(
    VOICE_INSTRUCTION_PROMPT_PREFIX.length,
    trimmedEnd.length - VOICE_INSTRUCTION_PROMPT_SUFFIX.length,
  );
  return parseInlineCode(codeSpan);
}

export function audioMimeTypeForPath(path: string): string | null {
  const match = /(\.[a-zA-Z0-9]{1,16})$/.exec(path);
  if (!match) return null;
  return AUDIO_EXTENSION_MIME_TYPES[match[1]!.toLowerCase()] ?? null;
}

export function validAttachmentId(id: string): boolean {
  return UUID_V4_PATTERN.test(id);
}

export function normalizeUploadMimeType(type: string): string {
  return type.split(";", 1)[0]!.trim().toLowerCase();
}

export function isPreviewableUploadType(type: string): boolean {
  return /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(normalizeUploadMimeType(type));
}

export function isUploadAudio(type: string): boolean {
  return /^audio\/(webm|mp4|x-m4a|ogg|opus|mpeg|wav|x-wav|aac|flac)$/.test(
    normalizeUploadMimeType(type),
  );
}

export function supportsUploadThumbnail(type: string): boolean {
  const normalized = normalizeUploadMimeType(type);
  return isPreviewableUploadType(normalized) && normalized !== "image/bmp";
}

export interface UploadAttachment {
  id: string;
  sessionId: string;
  filename: string;
  size: number;
  type: string;
  uploadedAt: string;
  path: string;
}
