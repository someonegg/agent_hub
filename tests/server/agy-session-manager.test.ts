import { execFileSync } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { expect, it, vi } from "vitest";

import { AgySessionManager } from "../../src/server/adapters/agy/session-manager.js";
import { TmuxLauncher } from "../../src/server/interaction/tmux-launcher.js";
import { SessionLaunchError } from "../../src/server/management/session-manager.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

const operationId = "00000000-0000-4000-8000-000000000001";
const nativeId = "11111111-2222-4333-8444-555555555555";
const socket = "/tmp/agy-test.sock";
const target = { socketPath: socket, sessionName: `ahub-${operationId}` };
const launchOptions = {
  operationId,
  workingDirectory: "/launch-directory",
  projectDirectory: "/project",
  taskName: "Task",
  worktree: false,
  permissionMode: "default" as const,
};

async function setup(trustWorkspaceForSession?: boolean) {
  const directory = await createTempDirectory("agy-manager-");
  const tmux = new TmuxLauncher(socket);
  return {
    directory,
    tmux,
    manager: new AgySessionManager(directory, tmux, "/custom bin/agy", trustWorkspaceForSession),
  };
}

it("builds create/resume arguments across permission modes", async () => {
  const cases = [
    ["default", false],
    ["auto", true],
    ["yolo", true],
  ] as const;
  for (const [permissionMode, resume] of cases) {
    const label = `mode=${permissionMode}, resume=${resume}`;
    const { directory, tmux, manager } = await setup();
    await writeFile(join(directory, ".ahub-env"), 'HTTPS_PROXY="http://proxy.local:8080"\n');
    const launch = vi
      .spyOn(tmux, "launchWithTarget")
      .mockImplementation(async (id, cwd, prepare, env) => {
        const argv = prepare(target);
        expect(id, label).toBe(operationId);
        expect(cwd, label).toBe("/launch-directory");
        expect(env, label).toEqual({ HTTPS_PROXY: "http://proxy.local:8080" });
        expect(argv.slice(0, -1), label).toEqual([
          "/custom bin/agy",
          "--settings",
          JSON.stringify({ showTips: false }),
          ...(permissionMode === "auto" ? ["--model=custom model", "--effort", "high"] : []),
          ...(resume ? ["--resume", nativeId] : []),
          ...(permissionMode === "auto" ? ["--mode", "auto"] : []),
          ...(permissionMode === "yolo" ? ["--dangerously-skip-permissions"] : []),
          "-i",
        ]);
        expect(argv.at(-1), label).toContain('"workingDirectory":"/launch-directory"');
        expect(argv.at(-1), label).toContain('"projectDirectory":"/project"');
        return {} as never;
      });
    await manager.launch({
      ...launchOptions,
      permissionMode,
      ...(permissionMode === "auto" ? { model: "custom model", effort: "high" } : {}),
      ...(resume ? { resumeNativeId: nativeId } : {}),
    });
    expect(launch, label).toHaveBeenCalledOnce();
  }
});

it("scopes workspace trust with project directory", async () => {
  const cases = [
    ["/launch-directory", undefined, ["/launch-directory"]],
    ["/project", nativeId, ["/launch-directory", "/project"]],
    [undefined, undefined, ["/launch-directory"]],
  ] as const;
  for (const [projectDirectory, resumeNativeId, trustedWorkspaces] of cases) {
    const label = `projectDirectory=${String(projectDirectory)}`;
    const { directory, tmux, manager } = await setup(true);
    const settingsPath = join(directory, "settings.json");
    const globalSettings = JSON.stringify({ trustedWorkspaces: ["/third-party"] });
    await writeFile(settingsPath, globalSettings);
    const launch = vi
      .spyOn(tmux, "launchWithTarget")
      .mockImplementation(async (_id, _cwd, prepare) => {
        const args = prepare(target);
        expect(JSON.parse(args[args.indexOf("--settings") + 1]!), label).toEqual({
          showTips: false,
          trustedWorkspaces,
        });
        return target;
      });
    await manager.launch({ ...launchOptions, projectDirectory, resumeNativeId });
    expect(launch, label).toHaveBeenCalledOnce();
    expect(await readFile(settingsPath, "utf8"), label).toBe(globalSettings);
  }
});

it("rejects worktree creation outside Git before launching tmux", async () => {
  const { directory, tmux, manager } = await setup();
  const launch = vi.spyOn(tmux, "launchWithTarget");
  await expect(
    manager.launch({ ...launchOptions, workingDirectory: directory, worktree: true }),
  ).rejects.toThrow("requires a working directory inside a Git repository");
  expect(launch).not.toHaveBeenCalled();
});

it("creates a canonicalized detached worktree and retains it on launch failure", async () => {
  const { directory, tmux, manager } = await setup(true);
  const repo = join(directory, "repo");
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "base",
    "--allow-empty",
  );
  const branches = git("branch", "--list");
  const worktree = join(await realpath(directory), ".agent-hub", "worktrees", operationId);
  const error = new SessionLaunchError("not_started", "tmux launch failed");
  vi.stubEnv("HOME", directory);
  vi.stubEnv("USERPROFILE", directory);
  try {
    vi.spyOn(tmux, "launchWithTarget").mockImplementation(async (_id, cwd, prepare) => {
      expect(cwd).toBe(worktree);
      const args = prepare(target);
      expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toEqual({
        showTips: false,
        trustedWorkspaces: [worktree, "/project"],
      });
      throw error;
    });
    await expect(
      manager.launch({ ...launchOptions, workingDirectory: repo, worktree: true }),
    ).rejects.toBe(error);
    expect(git("worktree", "list", "--porcelain")).toContain(
      `worktree ${worktree}\nHEAD ${git("rev-parse", "HEAD")}\ndetached`,
    );
    expect(git("branch", "--list")).toBe(branches);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("validates session identities", async () => {
  const { manager } = await setup();
  await expect(manager.launch({ ...launchOptions, resumeNativeId: "bad" })).rejects.toThrow(
    "Invalid resume identity",
  );
  await expect(manager.delete("../x")).rejects.toThrow("Invalid Antigravity session identity");
  await expect(manager.archive("../x")).rejects.toThrow("Invalid Antigravity session identity");
});

it("uses native cleanup for archive and delete while preserving artifacts", async () => {
  const { directory, tmux } = await setup();
  const command = join(directory, "fake agy");
  const manager = new AgySessionManager(directory, tmux, command);
  const transcript = join(
    directory,
    "brain",
    nativeId,
    ".system_generated",
    "logs",
    "transcript_full.jsonl",
  );
  const archiveDirectory = join(directory, "ahub_archived_sessions");
  const archive = join(archiveDirectory, `${nativeId}.jsonl`);
  const database = join(directory, "conversations", `${nativeId}.db`);
  const artifact = join(directory, "brain", nativeId, "plan.md");
  await mkdir(dirname(transcript), { recursive: true });
  await mkdir(dirname(database));
  await writeFile(artifact, "plan");
  await writeFile(join(directory, ".ahub-env"), 'HTTPS_PROXY="http://proxy.local:8080"\n');
  const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  await writeFile(
    command,
    `#!/bin/sh
set -eu
[ "\${HTTPS_PROXY:-}" = "http://proxy.local:8080" ]
database=${shellQuote(database)}
[ "$#" -eq 4 ]
[ "$1" = "conversations" ]
if [ "\${2:-}" = "list" ]; then
  [ "$3" = "--limit" ]
  [ "$4" = "0" ]
  [ "\${NO_COLOR:-}" = "1" ]
  [ "\${FORCE_COLOR:-}" = "0" ]
  if [ -f "$database" ]; then
    mode=$(cat "$database")
  else
    mode="absent"
  fi
  if [ "$mode" = "list unavailable" ]; then exit 2; fi
  if [ "$mode" = "unknown format" ]; then
    printf '%s\\n' "Unable to display conversations"
    exit 0
  fi
  printf '%s\\n' "Saved conversations: 1 (total 8.0 KB)" "ID  SIZE  MODIFIED  STATUS  TITLE"
  if [ "$mode" = "active" ]; then
    printf '%s\\n' "  ${nativeId.toUpperCase()} 8.0 KB 2026-12-06 active Test conversation"
  elif [ "$mode" != "incomplete list" ]; then
    title="Other conversation"
    if [ "$mode" = "title mentions UUID" ]; then title="Title mentions ${nativeId}"; fi
    printf '%s\\n' "  22222222-2222-4333-8444-555555555555 8.0 KB 2026-12-06 idle $title"
  fi
  exit 0
fi
[ "$2" = "clean" ]
[ "$3" = "--yes" ]
[ "$4" = "${nativeId}" ]
if [ ! -f "$database" ] || [ -s "$database" ]; then
  printf '%s\\n' "Native cleanup failed" >&2
  exit 3
fi
rm "$database"
`,
  );
  await chmod(command, 0o755);

  await writeFile(transcript, "history");
  await writeFile(database, "list unavailable");
  await expect(manager.delete(nativeId)).rejects.toThrow(
    /Native cleanup failed[\s\S]*conversations list/,
  );
  await expect(readFile(transcript, "utf8")).resolves.toBe("history");

  for (const mode of ["unknown format", "incomplete list", "title mentions UUID", "active"]) {
    await writeFile(database, mode);
    await expect(manager.delete(nativeId), mode).rejects.toThrow("Native cleanup failed");
    await expect(readFile(transcript, "utf8"), mode).resolves.toBe("history");
  }

  await mkdir(archiveDirectory);
  await writeFile(archive, "previous archive");
  await expect(manager.archive(nativeId)).rejects.toThrow("Native cleanup failed");
  await expect(readFile(transcript, "utf8")).resolves.toBe("history");
  await expect(readFile(archive, "utf8")).resolves.toBe("previous archive");
  await expect(readdir(archiveDirectory)).resolves.toEqual([`${nativeId}.jsonl`]);

  await writeFile(database, "");
  await manager.delete(nativeId);
  await expect(access(database)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(access(transcript)).rejects.toMatchObject({ code: "ENOENT" });

  await writeFile(transcript, "history to archive");
  await writeFile(database, "");
  await mkdir(archive);
  await expect(manager.archive(nativeId)).rejects.toThrow();
  await expect(access(database)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(transcript, "utf8")).resolves.toBe("history to archive");
  await expect(readdir(archiveDirectory)).resolves.toEqual([`${nativeId}.jsonl`]);
  await rmdir(archive);

  await manager.archive(nativeId);
  await expect(access(database)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(access(transcript)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(archive, "utf8")).resolves.toBe("history to archive");

  await manager.delete(nativeId);
  await expect(access(archive)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(artifact, "utf8")).resolves.toBe("plan");
});
