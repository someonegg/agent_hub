import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, copyFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { TASK_NAME_ERROR, validTaskName } from "../../../shared/task-name.js";
import { TmuxLauncher } from "../../interaction/tmux-launcher.js";
import {
  type SessionLaunchOptions,
  type SessionManager,
} from "../../management/session-manager.js";
import { archivePath, lstatIfPresent } from "../shared/file-archive.js";
import { readLaunchEnvironment } from "../shared/launch-environment.js";
import { exitSteps, resolveDirectory } from "../shared/session-management.js";
import { formatAgyBindingMessage } from "./binding-message.js";
import { validAgyId } from "./identity.js";
import { agyTranscriptPath } from "./paths.js";
import { createAgyWorktree } from "./worktree.js";

const execute = promisify(execFile);
const cleanupTimeoutMs = 25_000;

function confirmsConversationAbsent(stdout: string, nativeId: string): boolean {
  if (stdout.toLowerCase().includes(nativeId.toLowerCase()) || stdout.includes("\x1b"))
    return false;
  const output = stdout.trim();
  if (output === "No saved conversations found.") return true;
  const [summary, header, ...rows] = output.split(/\r?\n/).filter((line) => line.trim());
  const count = /^Saved conversations: (\d+) \(total [^)]+\)$/.exec(summary ?? "")?.[1];
  return (
    count !== undefined &&
    /^ID\s+SIZE\s+MODIFIED\s+STATUS\s+TITLE$/.test(header?.trim() ?? "") &&
    rows.length > 0 &&
    rows.length === Number(count) &&
    rows.every((row) => validAgyId(row.trimStart().split(/\s+/, 1)[0] ?? ""))
  );
}

export class AgySessionManager implements SessionManager {
  constructor(
    private readonly configDirectory: string,
    private readonly tmux: TmuxLauncher,
    private readonly command = "agy",
    private readonly trustWorkspaceForSession = false,
    private readonly homeDirectory?: string,
  ) {}
  isValidNativeId = validAgyId;
  resolveDirectory = resolveDirectory;
  async launch(options: SessionLaunchOptions) {
    if (options.resumeNativeId !== undefined && !this.isValidNativeId(options.resumeNativeId))
      throw new Error("Invalid resume identity");
    if (options.taskName !== undefined && !validTaskName(options.taskName))
      throw new Error(TASK_NAME_ERROR);
    const environment = await readLaunchEnvironment(this.configDirectory);
    const workingDirectory =
      options.worktree && options.resumeNativeId === undefined
        ? await createAgyWorktree(options.workingDirectory, options.operationId, this.homeDirectory)
        : options.workingDirectory;
    return this.tmux.launchWithTarget(
      options.operationId,
      workingDirectory,
      (target) => {
        const prompt = formatAgyBindingMessage(
          target,
          options.projectDirectory ?? null,
          workingDirectory,
          options.taskName ?? null,
          options.operationId,
        );
        let trustedWorkspaces: string[] | undefined;
        if (this.trustWorkspaceForSession) {
          trustedWorkspaces = [workingDirectory];
          if (options.projectDirectory && options.projectDirectory !== workingDirectory)
            trustedWorkspaces.push(options.projectDirectory);
        }
        const command = [
          this.command,
          "--settings",
          JSON.stringify({ showTips: false, trustedWorkspaces }),
        ];
        if (options.model !== undefined) command.push(`--model=${options.model}`);
        if (options.effort !== undefined) command.push("--effort", options.effort);
        if (options.resumeNativeId) command.push("--resume", options.resumeNativeId);
        if (options.permissionMode === "auto") command.push("--mode", "auto");
        if (options.permissionMode === "yolo") command.push("--dangerously-skip-permissions");
        command.push("-i", prompt);
        return command;
      },
      environment,
    );
  }
  async archive(nativeId: string): Promise<void> {
    if (!this.isValidNativeId(nativeId)) throw new Error("Invalid Antigravity session identity");
    const source = agyTranscriptPath(this.configDirectory, nativeId);
    if (!(await lstatIfPresent(source))?.isFile())
      throw new Error("Antigravity session history is missing or is not a regular file");
    const destination = archivePath(this.configDirectory, nativeId);
    const archiveDirectory = dirname(destination);
    const staged = join(archiveDirectory, `.${randomUUID()}.tmp`);
    await mkdir(archiveDirectory, { recursive: true });
    let retainStaged = false;
    try {
      await copyFile(source, staged, constants.COPYFILE_EXCL);
      await this.#cleanConversation(nativeId);
      await rm(source, { force: true });
      try {
        await rename(staged, destination);
      } catch (error) {
        try {
          await copyFile(staged, source, constants.COPYFILE_EXCL);
        } catch (restoreError) {
          retainStaged = true;
          throw new Error(`Could not publish or restore Antigravity history; backup: ${staged}`, {
            cause: new AggregateError([error, restoreError]),
          });
        }
        throw error;
      }
    } finally {
      if (!retainStaged) await rm(staged, { force: true });
    }
  }

  async delete(nativeId: string): Promise<void> {
    if (!this.isValidNativeId(nativeId)) throw new Error("Invalid Antigravity session identity");
    await this.#cleanConversation(nativeId);
    // Agy preserves files under brain/, including the transcript that Hub indexes.
    await rm(agyTranscriptPath(this.configDirectory, nativeId), { force: true });
    await rm(archivePath(this.configDirectory, nativeId), { force: true });
  }

  async #cleanConversation(nativeId: string) {
    const env = { ...process.env, ...(await readLaunchEnvironment(this.configDirectory)) };
    const deadline = Date.now() + cleanupTimeoutMs;
    try {
      await execute(this.command, ["conversations", "clean", "--yes", nativeId], {
        env,
        timeout: cleanupTimeoutMs,
        maxBuffer: 64 * 1024,
      });
    } catch (error) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw error;
      let stdout: string;
      try {
        ({ stdout } = await execute(this.command, ["conversations", "list", "--limit", "0"], {
          env: { ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
          timeout: remaining,
          maxBuffer: 8 * 1024 * 1024,
        }));
      } catch (listError) {
        throw new AggregateError([error, listError], `${String(error)}\n${String(listError)}`);
      }
      if (!confirmsConversationAbsent(stdout, nativeId)) throw error;
    }
  }
  exitSteps = exitSteps;
}
export const createAgySessionManager = (
  configDirectory: string,
  socket?: string,
  command?: string,
  trustWorkspaceForSession = false,
  homeDirectory?: string,
): SessionManager =>
  new AgySessionManager(
    configDirectory,
    new TmuxLauncher(socket),
    command,
    trustWorkspaceForSession,
    homeDirectory,
  );
