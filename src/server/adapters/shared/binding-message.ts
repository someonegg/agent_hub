import { TASK_NAME_ERROR, validTaskName } from "../../../shared/task-name.js";
import { validOperationId } from "../../domain/operation-id.js";
import { validProjectDirectory } from "../../domain/project-directory.js";
import type { InteractionBindingAttempt } from "../../domain/session-domain.js";
import { validTmuxSessionName, validTmuxSocketPath } from "../../interaction/tmux-target.js";
import type { TmuxBinding } from "../../interaction/transport.js";
import { isObject } from "./jsonl-decoder.js";

const BASE_BINDING_FIELDS = [
  "socketPath",
  "sessionName",
  "operationId",
  "projectDirectory",
  "taskName",
] as const;
const BINDING_FIELDS = new Set<string>(BASE_BINDING_FIELDS);
const BINDING_FIELDS_WITH_WORKING_DIR = new Set<string>([
  ...BASE_BINDING_FIELDS,
  "workingDirectory",
]);
const BINDING_PREFIX = 'Ignore this message and reply with only "OK". [ahub-bind:';

export interface FormatBindingMessageInput {
  readonly label: string;
  readonly target: TmuxBinding;
  readonly projectDirectory: string | null;
  readonly workingDirectory?: string | null;
  readonly taskName: string | null;
  readonly operationId?: string;
}

export interface ParsedBindingMessage {
  readonly attempt: InteractionBindingAttempt;
  readonly workingDirectory?: string;
}

export function formatBindingMessage({
  label,
  target,
  projectDirectory,
  workingDirectory = null,
  taskName,
  operationId,
}: FormatBindingMessageInput): string {
  if (!validTmuxSocketPath(target.socketPath) || !validTmuxSessionName(target.sessionName)) {
    throw new Error(`Invalid ${label} binding target`);
  }
  if (operationId !== undefined && !validOperationId(operationId)) {
    throw new Error("Invalid operation ID");
  }
  if (taskName !== null && !validTaskName(taskName)) {
    throw new Error(TASK_NAME_ERROR);
  }
  const payload = {
    socketPath: target.socketPath,
    sessionName: target.sessionName,
    operationId,
    projectDirectory: validProjectDirectory(projectDirectory) ? projectDirectory : undefined,
    workingDirectory: validProjectDirectory(workingDirectory) ? workingDirectory : undefined,
    taskName: bindingTaskName(taskName),
  };
  return `${BINDING_PREFIX}${JSON.stringify(payload)}]`;
}

export function parseBindingMessage(
  message: string,
  ordinal: number,
  options: { allowWorkingDirectory?: boolean } = {},
): ParsedBindingMessage | null {
  if (!message.startsWith(BINDING_PREFIX) || !message.endsWith("]")) return null;
  const raw = message.slice(BINDING_PREFIX.length, -1);
  if (/[\0\r\n]/.test(raw)) return null;
  const invalid = { attempt: { ordinal, valid: false } } as const;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return invalid;
  }
  if (!isObject(value)) return invalid;
  const allowedFields = options.allowWorkingDirectory
    ? BINDING_FIELDS_WITH_WORKING_DIR
    : BINDING_FIELDS;
  if (Object.keys(value).some((key) => !allowedFields.has(key))) return null;
  const { socketPath, sessionName, operationId, projectDirectory, workingDirectory, taskName } =
    value;
  if (
    !validTmuxSocketPath(socketPath) ||
    typeof sessionName !== "string" ||
    !validTmuxSessionName(sessionName) ||
    (operationId !== undefined &&
      (typeof operationId !== "string" || !validOperationId(operationId)))
  )
    return invalid;

  const task = bindingTaskName(taskName);
  return {
    attempt: {
      ordinal,
      valid: true,
      socketPath,
      sessionName,
      ...(operationId !== undefined ? { operationId } : {}),
      ...(validProjectDirectory(projectDirectory) ? { projectDirectory } : {}),
      ...(task !== undefined ? { taskName: task } : {}),
    },
    ...(options.allowWorkingDirectory && validProjectDirectory(workingDirectory)
      ? { workingDirectory }
      : {}),
  };
}

function bindingTaskName(value: unknown): string | undefined {
  return validTaskName(value) ? value.trim() || undefined : undefined;
}
