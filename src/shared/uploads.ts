import { UUID_V4_PATTERN, UUID_V4_SOURCE } from "./workspace-path.js";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_ID_SOURCE = UUID_V4_SOURCE;
export const UPLOAD_EXTENSION_SOURCE = "(?:\\.[a-zA-Z0-9]{1,16})?";
export const VOICE_RECORDING_INSTRUCTION =
  "The first attachment is a voice recording containing the user's instructions. Listen to it and follow those instructions. If you cannot read audio directly, transcribe it if possible or let the user know.";
export const VOICE_INSTRUCTION_TITLE = "Voice instruction";

export function isVoiceRecordingInstruction(text: string): boolean {
  return text.trim() === VOICE_RECORDING_INSTRUCTION;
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
