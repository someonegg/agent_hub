import { isAbsolute } from "node:path";

import { TASK_NAME_ERROR, validTaskName } from "../../../shared/task-name.js";
import { validOperationId } from "../../domain/operation-id.js";
import { validProjectDirectory } from "../../domain/project-directory.js";
import type { InteractionBindingAttempt } from "../../domain/session-domain.js";
import { shellQuote } from "../../interaction/tmux-launcher.js";
import { validTmuxSessionName } from "../../interaction/tmux-target.js";

export const BINDING_MARKER = "AHUB_TMUX_BIND_V3";

export function formatBindingCommand(
  operationId: string,
  projectDirectory: string | null | undefined,
  taskName: string | null,
): string {
  if (taskName !== null && !validTaskName(taskName)) throw new Error(TASK_NAME_ERROR);
  const project = validProjectDirectory(projectDirectory) ? projectDirectory : "";
  return `! printf '${BINDING_MARKER}\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "\${TMUX%%,*}" "$AHUB_TMUX_SESSION_NAME" ${shellQuote(operationId)} ${shellQuote(project)} ${shellQuote(JSON.stringify(taskName))}`;
}

/** Parse protocol fields only after the adapter has established native provenance. */
export function bindingAttempts(
  lines: readonly string[],
  ordinal: number,
): InteractionBindingAttempt[] {
  const found: InteractionBindingAttempt[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (lines[index] !== BINDING_MARKER) continue;
    const socketPath = lines[index + 1] ?? "";
    const sessionName = lines[index + 2] ?? "";
    const operationId = lines[index + 3] ?? "";
    const projectDirectory = lines[index + 4];
    let taskName: string | undefined;
    try {
      const value: unknown = JSON.parse(lines[index + 5] ?? "");
      if (validTaskName(value)) taskName = value.trim() || undefined;
    } catch {
      /* Optional metadata cannot invalidate a binding. */
    }
    if (
      !isAbsolute(socketPath) ||
      !validTmuxSessionName(sessionName) ||
      (operationId && !validOperationId(operationId))
    ) {
      found.push({ ordinal, valid: false });
      continue;
    }
    found.push({
      ordinal,
      valid: true,
      socketPath,
      sessionName,
      ...(operationId ? { operationId } : {}),
      ...(validProjectDirectory(projectDirectory) ? { projectDirectory } : {}),
      ...(taskName ? { taskName } : {}),
    });
  }
  return found;
}
export function mergeBindingMetadata(
  previous: { projectDirectory: string | null; taskName: string | null },
  attempts: readonly InteractionBindingAttempt[],
) {
  let { projectDirectory, taskName } = previous;
  for (const attempt of attempts) {
    if (!attempt.valid) continue;
    if (validProjectDirectory(attempt.projectDirectory))
      projectDirectory = attempt.projectDirectory;
    if (validTaskName(attempt.taskName) && attempt.taskName.trim())
      taskName = attempt.taskName.trim();
  }
  return { projectDirectory, taskName };
}
