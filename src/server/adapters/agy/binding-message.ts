import type { InteractionBindingAttempt } from "../../domain/session-domain.js";
import type { TmuxBinding } from "../../interaction/transport.js";
import { formatBindingMessage, parseBindingMessage } from "../shared/binding-message.js";

export interface ParsedAgyBinding {
  readonly attempt: InteractionBindingAttempt;
  /** The launch directory is adapter-private evidence; the transcript has no cwd. */
  readonly workingDirectory?: string;
}

export function formatAgyBindingMessage(
  target: TmuxBinding,
  projectDirectory: string | null,
  workingDirectory: string | null,
  taskName: string | null,
  operationId?: string,
): string {
  return formatBindingMessage({
    label: "Antigravity",
    target,
    projectDirectory,
    workingDirectory,
    taskName,
    operationId,
  });
}

export function parseAgyBindingMessage(message: string, ordinal: number): ParsedAgyBinding | null {
  return parseBindingMessage(message, ordinal, { allowWorkingDirectory: true });
}
