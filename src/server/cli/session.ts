import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import {
  type HubOperation,
  INTERACTION_KEYS,
  MAX_INTERACTION_KEY_SEQUENCE_LENGTH,
  MAX_INTERACTION_MESSAGE_BYTES,
  type SessionListResponse,
  type SessionMessagesResponse,
  type TerminalResponse,
  type TmuxTarget,
} from "../../shared/api-contract.js";
import { isPermissionMode } from "../../shared/permission-mode.js";
import { parseLaunchOverrides, SESSION_EFFORTS } from "../../shared/session-launch-overrides.js";
import { MAX_SESSION_MESSAGES_LIMIT } from "../../shared/session-messages.js";
import { TASK_NAME_ERROR, validTaskName } from "../../shared/task-name.js";
import { resolvePathOption } from "../config.js";
import { normalizeMessage } from "../interaction/message.js";
import { CommandError, commandFailure } from "./command-error.js";
import { output, outputFailure } from "./output.js";
import { recoverMessageQuery, SessionClient } from "./session-client.js";
import { followInspect } from "./session-follow.js";
import {
  type CliResult,
  formatResult,
  mapInspect,
  mapList,
  mapTerminal,
} from "./session-output.js";
import { waitForLaunch, waitForOperation } from "./session-wait.js";

const launchFlags = ["yolo", "permission-mode", "model", "effort"];
const launchHelp = `[--permission-mode <default|auto|yolo> | --yolo] [--model <name>] [--effort <${SESSION_EFFORTS.join("|")}>]`;

const sessionHelp = `Usage: ahub-cli session <command> [options]
  list [--project <directory>] [--task <name>] [--all]
  create --project <directory> [--task <name>] [--cwd <directory>] [--agent <nickname>] [--worktree] ${launchHelp}
  resume <id> ${launchHelp}
  send <id> (--message <text> | --stdin) [--force]
  inspect <id> [--limit 1-${MAX_SESSION_MESSAGES_LIMIT}] [--after <number> | --before <number>] [--follow [--count <N>]]
  terminal <id>
  keys <id> <key...> [--force]
  interrupt <id>
  handoff <id>
  exit <id> | archive <id> | delete <id>
Options: --url <http(s)-url> --json --timeout <seconds> (default 15; follow: 30 per request; exit/archive/delete: 45; create/resume: 60; create --worktree: 120)
Permission mode: default preserves native configuration; auto uses native automatic approval; --yolo is shorthand for --permission-mode yolo.
List: excludes archived sessions unless --all is set.
Follow: timeout applies to each HTTP request; observation continues until stopped.
Address: --url, AGENT_HUB_URL, http://127.0.0.1:4173
Messages: update indicates progress; response indicates a reply, not verified task completion.
Input: send/keys require connected and idle; --force skips the idle check, allowing input while working.
Send: messages starting with / are rejected by the CLI; --force skips this check too.
Keys: ${INTERACTION_KEYS.filter((key) => key !== "interrupt").join(", ")}
clearInput: Ctrl+E then Ctrl+U. Send runs clearInput before pasting. Interrupt runs it before Esc.
Completion: idle/response do not end --follow; verify results before exit/archive/delete.`;

export function parseSessionArguments(args: string[], environmentUrl?: string) {
  const { values, positionals } = validateArguments(() =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        url: { type: "string" },
        json: { type: "boolean" },
        timeout: { type: "string" },
        project: { type: "string" },
        task: { type: "string" },
        all: { type: "boolean" },
        cwd: { type: "string" },
        agent: { type: "string" },
        worktree: { type: "boolean" },
        yolo: { type: "boolean" },
        "permission-mode": { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        message: { type: "string" },
        stdin: { type: "boolean" },
        force: { type: "boolean" },
        limit: { type: "string" },
        after: { type: "string" },
        before: { type: "string" },
        follow: { type: "boolean" },
        count: { type: "string" },
        help: { type: "boolean" },
      },
    }),
  );
  if (values.help || positionals.length === 0) {
    return { values, positionals, help: true as const };
  }
  const [command, id, ...keys] = positionals;
  const allowed: Record<string, string[]> = {
    list: ["project", "task", "all"],
    create: ["task", "cwd", "project", "agent", "worktree", ...launchFlags],
    resume: launchFlags,
    send: ["message", "stdin", "force"],
    inspect: ["limit", "after", "before", "follow", "count"],
    terminal: [],
    keys: ["force"],
    interrupt: [],
    handoff: [],
    exit: [],
    archive: [],
    delete: [],
  };
  if (!Object.hasOwn(allowed, command))
    throw new CommandError("invalid_arguments", "Unknown session command");
  for (const key of Object.keys(values)) {
    if (!["url", "json", "timeout", "help", ...allowed[command]!].includes(key))
      throw new CommandError("invalid_arguments", `--${key} is not supported by ${command}`);
  }
  const overrides = validateArguments(() => parseLaunchOverrides(values.model, values.effort));
  const requestedPermissionMode = values["permission-mode"];
  if (
    requestedPermissionMode !== undefined &&
    (!isPermissionMode(requestedPermissionMode) || values.yolo !== undefined)
  )
    throw new CommandError(
      "invalid_arguments",
      "Use --permission-mode default|auto|yolo or --yolo exclusively",
    );
  const permissionMode = values.yolo ? "yolo" : (requestedPermissionMode ?? "default");
  if (values.task !== undefined && !validTaskName(values.task))
    throw new CommandError("invalid_arguments", TASK_NAME_ERROR);
  const acceptsSessionId = command !== "list" && command !== "create";
  const invalidPositionals = acceptsSessionId
    ? !id || (command !== "keys" && positionals.length !== 2)
    : positionals.length !== 1;
  if (invalidPositionals)
    throw new CommandError("invalid_arguments", "Invalid session command arguments");
  if (command === "create" && !values.project)
    throw new CommandError("invalid_arguments", "create requires --project");
  for (const option of ["project", "cwd"] as const) {
    if (values[option] !== undefined) {
      values[option] = validateArguments(() => resolvePathOption(option, values[option]!));
    }
  }
  if (
    command === "send" &&
    Number(values.message !== undefined) + Number(values.stdin === true) !== 1
  )
    throw new CommandError(
      "invalid_arguments",
      "send requires exactly one of --message and --stdin",
    );
  if (
    command === "keys" &&
    (keys.length === 0 ||
      keys.length > MAX_INTERACTION_KEY_SEQUENCE_LENGTH ||
      keys.some(
        (key) => key === "interrupt" || !(INTERACTION_KEYS as readonly string[]).includes(key),
      ))
  )
    throw new CommandError(
      "invalid_arguments",
      "Unsupported key sequence; use session interrupt for interruption",
    );
  let defaultSeconds = 15;
  if (command === "create" || command === "resume") defaultSeconds = values.worktree ? 120 : 60;
  else if (["exit", "archive", "delete"].includes(command)) defaultSeconds = 45;
  else if (values.follow) defaultSeconds = 30;
  const seconds = values.timeout === undefined ? defaultSeconds : Number(values.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds * 1000 > 2_147_483_647)
    throw new CommandError(
      "invalid_arguments",
      "timeout must be a positive number of seconds within the supported range",
    );
  const base = validateArguments(
    () => new URL(values.url ?? environmentUrl ?? "http://127.0.0.1:4173"),
  );
  if (base.protocol !== "http:" && base.protocol !== "https:")
    throw new CommandError("invalid_arguments", "Only HTTP and HTTPS URLs are supported");
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/")
    throw new CommandError("invalid_arguments", "URL must contain only an HTTP or HTTPS origin");

  if (values.count !== undefined && !values.follow)
    throw new CommandError("invalid_arguments", "--count requires --follow");
  if (
    values.count !== undefined &&
    (!/^\d+$/.test(values.count) ||
      !Number.isSafeInteger(Number(values.count)) ||
      Number(values.count) < 1)
  )
    throw new CommandError("invalid_arguments", "count must be a positive safe integer");
  if (command === "inspect") {
    if (values.before !== undefined && (values.after !== undefined || values.follow))
      throw new CommandError(
        "invalid_arguments",
        "--before cannot be combined with --after or --follow",
      );
    for (const name of ["limit", "after", "before"] as const) {
      const value = values[name];
      if (value === undefined) continue;
      const number = Number(value);
      if (
        !/^\d+$/.test(value) ||
        !Number.isSafeInteger(number) ||
        (name === "limit" && (number < 1 || number > MAX_SESSION_MESSAGES_LIMIT))
      )
        throw new CommandError("invalid_arguments", `Invalid ${name}`);
    }
  }
  if (command === "send" && values.message !== undefined)
    validateSendMessage(values.message, values.force);
  return {
    values,
    positionals,
    command,
    id,
    keys,
    seconds,
    base,
    permissionMode,
    overrides,
    help: false as const,
  };
}

/** One invocation owns one deadline and never retries a submitted mutation. */
export async function runSessionCommand(args: string[]): Promise<void> {
  let json = args.includes("--json");
  let client: SessionClient | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let following = false;
  let launchDiagnostics: { sessionId: string | null; tmux: TmuxTarget | null } | undefined;
  const abort = new AbortController();
  const interrupt = () => abort.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const parsed = parseSessionArguments(args, process.env.AGENT_HUB_URL);
    const { values } = parsed;
    json = values.json ?? false;
    if (parsed.help) {
      console.log(sessionHelp);
      return;
    }
    const { command, id, keys, seconds, base, permissionMode } = parsed;
    following = values.follow === true;
    if (!following) timer = setTimeout(() => abort.abort(), seconds * 1000);
    client = new SessionClient(base, abort.signal);
    const api = client.request;
    const path = `/api/v1/sessions/${encodeURIComponent(id ?? "")}`;
    let result: CliResult;
    if (command === "list") {
      const list = await api<SessionListResponse>("/api/v1/sessions");
      const project = values.project;
      const task = values.task?.trim();
      const taskList =
        task === undefined
          ? list
          : { ...list, sessions: list.sessions.filter((session) => session.taskName === task) };
      result = mapList(taskList, project, values.all);
    } else if (command === "inspect") {
      const query = new URLSearchParams({ limit: values.limit ?? "10" });
      for (const name of ["after", "before"] as const) {
        if (values[name] !== undefined) query.set(name, values[name]);
      }
      if (following) {
        await followInspect({
          path,
          query,
          base,
          signal: abort.signal,
          timeoutMs: seconds * 1000,
          count: values.count === undefined ? undefined : Number(values.count),
          json,
        });
        return;
      }
      try {
        result = mapInspect(await api<SessionMessagesResponse>(`${path}/messages?${query}`));
      } catch (error) {
        if (!recoverMessageQuery(error, query)) throw error;
        result = mapInspect(await api<SessionMessagesResponse>(`${path}/messages?${query}`));
      }
    } else if (command === "terminal")
      result = mapTerminal(await api<TerminalResponse>(`${path}/terminal`));
    else if (["send", "keys", "interrupt", "handoff"].includes(command)) {
      if (command === "send") {
        const input = values.stdin ? await readStdin(abort.signal) : values.message!;
        const message = validateSendMessage(input, values.force);
        await api(`${path}/messages`, "POST", { message, requireIdle: !values.force });
      } else if (command === "handoff") await api(`${path}/handoff-pane-binding`, "POST", {});
      else
        await api(
          `${path}/keys`,
          "POST",
          command === "interrupt" ? { keys: ["interrupt"] } : { keys, requireIdle: !values.force },
        );
      result = { sessionId: id!, status: "sent" };
    } else {
      const launch = command === "create" || command === "resume";
      let operationPath = command === "delete" ? path : `${path}/${command}`;
      let body: object = {};
      if (command === "create") {
        operationPath = "/api/v1/sessions";
        body = {
          projectDirectory: values.project!,
          taskName: values.task?.trim(),
          ...(values.cwd === undefined ? {} : { workingDirectory: values.cwd }),
          worktree: values.worktree ?? false,
          permissionMode,
          ...parsed.overrides,
          ...(values.agent === undefined ? {} : { agent: values.agent }),
          requestId: randomUUID(),
        };
      } else if (command === "resume") {
        operationPath = "/api/v1/sessions";
        body = {
          resumeSessionId: id,
          permissionMode,
          ...parsed.overrides,
          requestId: randomUUID(),
        };
      }
      if (launch) launchDiagnostics = { sessionId: command === "resume" ? id! : null, tmux: null };
      let operation = await api<HubOperation>(
        operationPath,
        command === "delete" ? "DELETE" : "POST",
        body,
      );
      operation = await waitForOperation(operation, api, abort.signal, (current) => {
        if (launchDiagnostics) {
          launchDiagnostics.sessionId = current.sessionId ?? launchDiagnostics.sessionId;
          if (current.target)
            launchDiagnostics.tmux = {
              socketPath: current.target.socketPath,
              sessionName: current.target.sessionName,
            };
        }
      });
      const nativeSessionId = launch
        ? await waitForLaunch(operation.sessionId, api, abort.signal)
        : null;
      result = {
        sessionId: operation.sessionId,
        status: "succeeded",
        ...(launch ? { nativeSessionId, tmux: launchDiagnostics?.tmux ?? null } : {}),
      };
    }
    output(result, json, json ? "" : formatResult(command, result));
  } catch (error) {
    if (following && abort.signal.aborted) return;
    const failure = commandFailure(error, client?.mutationSubmitted ?? false);
    if (launchDiagnostics) failure.diagnostics = launchDiagnostics;
    outputFailure(failure, json);
  } finally {
    clearTimeout(timer);
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

async function readStdin(signal: AbortSignal): Promise<string> {
  return new Promise((accept, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      process.stdin.removeListener("data", data);
      process.stdin.removeListener("end", end);
      process.stdin.removeListener("error", fail);
      signal.removeEventListener("abort", stop);
      process.stdin.pause();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const stop = () => fail(new Error("Command interrupted or timed out"));
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_INTERACTION_MESSAGE_BYTES * 2)
        fail(
          new CommandError(
            "invalid_arguments",
            `Message exceeds ${MAX_INTERACTION_MESSAGE_BYTES / 1024} KiB`,
          ),
        );
      else chunks.push(chunk);
    };
    const end = () => {
      cleanup();
      accept(Buffer.concat(chunks).toString("utf8"));
    };
    if (signal.aborted) {
      stop();
      return;
    }
    process.stdin.on("data", data).once("end", end).once("error", fail);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export function validateSendMessage(input: string, force = false): string {
  const message = validateArguments(() => normalizeMessage(input));
  if (!force && message.startsWith("/"))
    throw new CommandError(
      "invalid_arguments",
      "Message must not start with /; use --force to send it intentionally",
    );
  return message;
}

function validateArguments<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    throw new CommandError(
      "invalid_arguments",
      error instanceof Error ? error.message : String(error),
    );
  }
}
