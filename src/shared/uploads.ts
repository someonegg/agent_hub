export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_ID_SOURCE =
  "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
const ATTACHMENT_ID_PATTERN = new RegExp(`^${ATTACHMENT_ID_SOURCE}$`);

export function validAttachmentId(id: string): boolean {
  return ATTACHMENT_ID_PATTERN.test(id);
}

export function isPreviewableUploadType(type: string): boolean {
  return /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(type);
}

export function isUploadAudio(type: string): boolean {
  return /^audio\/(webm|mp4|x-m4a|ogg|opus|mpeg|wav|x-wav|aac|flac)$/.test(
    type.split(";", 1)[0]!.trim().toLowerCase(),
  );
}

export function supportsUploadThumbnail(type: string): boolean {
  return isPreviewableUploadType(type) && type !== "image/bmp";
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
