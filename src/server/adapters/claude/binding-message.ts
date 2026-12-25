import type { InteractionBindingAttempt } from "../../domain/session-domain.js";
import type { TmuxBinding } from "../../interaction/transport.js";
import { formatBindingMessage, parseBindingMessage } from "../shared/binding-message.js";

export function formatClaudeBindingMessage(
  target: TmuxBinding,
  projectDirectory: string | null,
  taskName: string | null,
  operationId?: string,
): string {
  return formatBindingMessage({
    label: "Claude",
    target,
    projectDirectory,
    taskName,
    operationId,
  });
}

export function parseClaudeBindingMessage(
  message: string,
  ordinal: number,
): InteractionBindingAttempt | null {
  return parseBindingMessage(message, ordinal)?.attempt ?? null;
}
