import { UUID_V4_PATTERN, UUID_V4_SOURCE } from "./workspace-path.js";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_ID_SOURCE = UUID_V4_SOURCE;
export const UPLOAD_EXTENSION_SOURCE = "(?:\\.[a-zA-Z0-9]{1,16})?";
export const VOICE_INSTRUCTION_PREFIX = "Voice instruction: ";
export const VOICE_RECORDING_INSTRUCTION =
  "Listen to the voice instruction recording above and follow the user's instructions. If you cannot read audio directly, transcribe it if possible or let the user know.";
export const VOICE_INSTRUCTION_TITLE = "Voice instruction";

export function isVoiceRecordingInstruction(text: string): boolean {
  return text.trim() === VOICE_RECORDING_INSTRUCTION;
}

export function extractVoiceInstructionEntry(body: string): string | null {
  const newlineIndex = body.indexOf("\n");
  if (newlineIndex === -1) return null;
  const firstLine = body.slice(0, newlineIndex).replace(/\r$/, "");
  const rest = body.slice(newlineIndex + 1);
  if (!firstLine.startsWith(VOICE_INSTRUCTION_PREFIX) || !isVoiceRecordingInstruction(rest)) {
    return null;
  }
  return firstLine.slice(VOICE_INSTRUCTION_PREFIX.length);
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
