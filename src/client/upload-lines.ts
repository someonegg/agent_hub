import {
  ATTACHMENT_ID_SOURCE,
  extractVoiceInstructionEntry,
  isUploadAudio,
  UPLOAD_EXTENSION_SOURCE,
  VOICE_INSTRUCTION_PREFIX,
  VOICE_RECORDING_INSTRUCTION,
} from "../shared/uploads";

export { VOICE_RECORDING_INSTRUCTION };

const MIME_TYPE_PATTERN =
  /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+(?:;\s*[^\r\n)\u2028\u2029]*)?$/;
const UPLOAD_MARKER = " (upload: ";

export interface UploadLineInput {
  path: string;
  filename: string;
  type: string;
}

export interface ParsedUploadEntry {
  id: string;
  path: string;
  filename: string;
  type: string;
}

export interface ParsedUploadLine extends ParsedUploadEntry {
  ordinal: number;
}

function formatUploadEntry(attachment: UploadLineInput): string {
  const formattedPath = /[\s"'\\\u2028\u2029]/.test(attachment.path)
    ? encodeJsonString(attachment.path)
    : attachment.path;
  const filename = attachment.filename.trim() ? attachment.filename : "file";
  const trimmedType = attachment.type.trim();
  const type = MIME_TYPE_PATTERN.test(trimmedType) ? trimmedType : "application/octet-stream";
  return `${formattedPath}${UPLOAD_MARKER}${encodeJsonString(filename)}, ${type})`;
}

export function formatUploadLine(ordinal: number, attachment: UploadLineInput): string {
  return `${ordinal}. ${formatUploadEntry(attachment)}`;
}

export function formatVoiceInstructionLine(recording: UploadLineInput): string {
  return `${VOICE_INSTRUCTION_PREFIX}${formatUploadEntry(recording)}`;
}

export function formatAttachmentMessage(
  attachments: readonly UploadLineInput[],
  message: string,
): string {
  const lines = attachments.map((attachment, index) => formatUploadLine(index + 1, attachment));
  return [lines.join("\n"), message].filter(Boolean).join("\n\n");
}

export function formatVoiceInstructionMessage(
  recording: UploadLineInput,
  attachments: readonly UploadLineInput[],
): string {
  return formatAttachmentMessage(
    attachments,
    `${formatVoiceInstructionLine(recording)}\n${VOICE_RECORDING_INSTRUCTION}`,
  );
}

export function interactionMessageBytes(message: string): number {
  return new TextEncoder().encode(message.replace(/\r\n?/g, "\n")).byteLength;
}

function parseUploadEntry(entry: string, sessionId: string): ParsedUploadEntry | null {
  let path: string;
  let afterPath: string;
  if (entry.startsWith('"')) {
    const parsed = parseJsonStringPrefix(entry);
    if (!parsed) return null;
    path = parsed.value;
    afterPath = parsed.rest;
  } else {
    const markerIndex = entry.indexOf(UPLOAD_MARKER);
    if (markerIndex <= 0) return null;
    path = entry.slice(0, markerIndex);
    if (/\s/.test(path)) return null;
    afterPath = entry.slice(markerIndex);
  }

  if (!afterPath.startsWith(UPLOAD_MARKER) || !afterPath.endsWith(")")) return null;
  const metadata = afterPath.slice(UPLOAD_MARKER.length, -1);
  const parsedFilename = parseJsonStringPrefix(metadata);
  if (!parsedFilename || !parsedFilename.value.trim() || !parsedFilename.rest.startsWith(", "))
    return null;
  const type = parsedFilename.rest.slice(2);
  if (!MIME_TYPE_PATTERN.test(type)) return null;

  const attachmentId = extractAttachmentId(path, sessionId);
  if (!attachmentId) return null;

  return {
    id: attachmentId,
    path,
    filename: parsedFilename.value,
    type,
  };
}

export function parseUploadLine(line: string, sessionId: string): ParsedUploadLine | null {
  if (!sessionId) return null;
  const ordinalMatch = /^(\d+)\.\s+([\s\S]*)$/.exec(line);
  if (!ordinalMatch) return null;
  const ordinal = Number(ordinalMatch[1]);
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) return null;

  const parsed = parseUploadEntry(ordinalMatch[2]!, sessionId);
  if (!parsed) return null;
  return { ordinal, ...parsed };
}

function parseVoiceInstructionBody(body: string, sessionId: string): ParsedUploadEntry | null {
  const entry = extractVoiceInstructionEntry(body);
  if (!entry) return null;
  const parsed = parseUploadEntry(entry, sessionId);
  return parsed && isUploadAudio(parsed.type) ? parsed : null;
}

export function splitLeadingUploadLines(
  markdown: string,
  sessionId: string,
): { uploads: ParsedUploadLine[]; voiceRecording: ParsedUploadEntry | null; body: string } {
  const unchanged = { uploads: [], voiceRecording: null, body: markdown };
  if (!sessionId || !markdown) return unchanged;
  const lines = markdown.split(/\r?\n/);
  const uploads: ParsedUploadLine[] = [];
  let index = 0;
  while (index < lines.length) {
    const parsed = parseUploadLine(lines[index]!, sessionId);
    if (!parsed || parsed.ordinal !== uploads.length + 1) break;
    uploads.push(parsed);
    index++;
  }
  if (uploads.length > 0 && lines[index]?.trim()) return unchanged;
  while (index < lines.length && lines[index]!.trim() === "") index++;
  const rawBody = lines.slice(index).join("\n");
  const voiceRecording = parseVoiceInstructionBody(rawBody, sessionId);
  if (!uploads.length && !voiceRecording) return unchanged;
  return {
    uploads,
    voiceRecording,
    body: voiceRecording ? "" : rawBody,
  };
}

function encodeJsonString(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function parseJsonStringPrefix(input: string): { value: string; rest: string } | null {
  if (!input.startsWith('"')) return null;
  for (let index = 1; index < input.length; index++) {
    const char = input[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (char !== '"') continue;
    const end = index + 1;
    try {
      const value: string = JSON.parse(input.slice(0, end));
      return { value, rest: input.slice(end) };
    } catch {
      return null;
    }
  }
  return null;
}

function extractAttachmentId(path: string, sessionId: string): string | null {
  const escapedSessionId = sessionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(?:^|[/\\\\])${escapedSessionId}[/\\\\](${ATTACHMENT_ID_SOURCE})${UPLOAD_EXTENSION_SOURCE}$`,
  );
  return pattern.exec(path)?.[1] ?? null;
}
