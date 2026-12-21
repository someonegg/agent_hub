import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { TmuxLauncher } from "../../interaction/tmux-launcher.js";
import type { SessionLaunchOptions, SessionManager } from "../../management/session-manager.js";
import { readLaunchEnvironment } from "../shared/launch-environment.js";
import { exitSteps, resolveDirectory } from "../shared/session-management.js";
import { codexBindingCommand } from "./interaction-parser.js";

const execute = promisify(execFile);

function projectTrustOverride(directory: string): string {
  // A quoted key inside the table keeps dots in the path out of the override's key path.
  // TOML basic strings use the same escapes as JSON for paths, and also require escaping DEL.
  const key = JSON.stringify(directory).replaceAll("\x7f", "\\u007f");
  return `projects={ ${key} = { trust_level = "trusted" } }`;
}

export class CodexSessionManager implements SessionManager {
  constructor(
    private readonly configDirectory: string,
    private readonly tmux = new TmuxLauncher(),
    private readonly command = "codex",
    private readonly trustWorkspaceForSession = false,
  ) {}

  resolveDirectory = resolveDirectory;
  isValidNativeId(nativeId: string): boolean {
    return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(nativeId);
  }
  launch({
    operationId,
    workingDirectory,
    worktree,
    permissionMode,
    resumeNativeId,
    projectDirectory,
    taskName,
    model,
    effort,
  }: SessionLaunchOptions) {
    if (resumeNativeId !== undefined && !this.isValidNativeId(resumeNativeId))
      throw new Error("Invalid resume identity");
    const command = [
      this.command,
      ...(resumeNativeId ? ["resume", resumeNativeId] : []),
      "--no-daemon",
      "--no-alt-screen",
      ...(this.trustWorkspaceForSession && projectDirectory
        ? ["-c", projectTrustOverride(projectDirectory)]
        : []),
      "-c",
      "tui.show_tooltips=false",
      ...(worktree ? ["--worktree"] : []),
      ...(permissionMode === "auto"
        ? ["--approve-for-me"]
        : permissionMode === "yolo"
          ? ["--yolo"]
          : []),
      ...(model === undefined ? [] : [`--model=${model}`]),
      ...(effort === undefined ? [] : ["-c", `model_reasoning_effort="${effort}"`]),
      codexBindingCommand(operationId, projectDirectory, taskName ?? null),
    ];
    return readLaunchEnvironment(this.configDirectory).then((environment) =>
      this.tmux.launch(operationId, workingDirectory, command, {
        ...environment,
        CODEX_HOME: this.configDirectory,
      }),
    );
  }
  exitSteps = exitSteps;
  async archive(nativeId: string) {
    await this.#command(["archive", nativeId]);
  }
  async delete(nativeId: string) {
    await this.#command(["delete", nativeId, "--force"]);
  }
  async #command(args: string[]) {
    if (!this.isValidNativeId(args[1]!)) throw new Error("Session has no valid native UUID");
    const environment = await readLaunchEnvironment(this.configDirectory);
    await execute(this.command, args, {
      env: { ...process.env, ...environment, CODEX_HOME: this.configDirectory },
      timeout: 25_000,
      maxBuffer: 64 * 1024,
    });
  }
}

export const createCodexSessionManager = (
  configDirectory: string,
  socket?: string,
  command?: string,
  trustWorkspaceForSession = false,
): SessionManager =>
  new CodexSessionManager(
    configDirectory,
    new TmuxLauncher(socket),
    command,
    trustWorkspaceForSession,
  );
