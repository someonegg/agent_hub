import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { CommandError } from "../../src/server/cli/command-error.js";
import {
  parseSessionArguments,
  runSessionCommand,
  validateSendMessage,
} from "../../src/server/cli/session.js";
import { createTempDirectory } from "../helpers/temp-directories.js";
import { TEST_CA, TEST_SERVER_CERTIFICATE, TEST_SERVER_KEY } from "./tls-fixtures.js";

it("parses optional model and effort independently for create and resume", () => {
  for (const args of [
    ["create", "--project", "/tmp"],
    ["resume", "session"],
  ]) {
    for (const [flags, overrides] of [
      [[], {}],
      [["--model", " custom-model "], { model: "custom-model" }],
      [["--effort", "high"], { effort: "high" }],
      [["--model", "custom-model", "--effort", "max"], { model: "custom-model", effort: "max" }],
    ] as const) {
      expect(parseSessionArguments([...args, ...flags])).toMatchObject({ overrides });
    }
    expect(() => parseSessionArguments([...args, "--effort", "none"])).toThrow(/effort must/);
    expect(() => parseSessionArguments([...args, "--model", " "])).toThrow(/model must/);
  }
});

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    ),
  );
});
async function serve(
  handler: (req: IncomingMessage, res: ServerResponse, body: any) => void,
  secure = false,
) {
  const listener = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    handler(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
  };
  const server = secure
    ? createSecureServer({ cert: TEST_SERVER_CERTIFICATE, key: TEST_SERVER_KEY }, listener)
    : createServer(listener);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `${secure ? "https" : "http"}://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function cli(args: string[], stdin = "", env: Record<string, string | undefined> = {}) {
  const needsSubprocess = stdin !== "" || args.includes("--stdin") || "NODE_EXTRA_CA_CERTS" in env;
  if (!needsSubprocess) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...parts) => {
      stdout.push(parts.map(String).join(" "));
    });
    const error = vi.spyOn(console, "error").mockImplementation((...parts) => {
      stderr.push(parts.map(String).join(" "));
    });
    const previousExitCode = process.exitCode;
    const overrides: Record<string, string | undefined> = {
      AGENT_HUB_URL: "http://127.0.0.1:1",
      ...env,
    };
    const previousEnv = new Map<string, string | undefined>();
    process.exitCode = 0;
    for (const [key, value] of Object.entries(overrides)) {
      previousEnv.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      await runSessionCommand(args);
      return {
        code: Number(process.exitCode ?? 0),
        stdout: stdout.length > 0 ? `${stdout.join("\n")}\n` : "",
        stderr: stderr.length > 0 ? `${stderr.join("\n")}\n` : "",
      };
    } finally {
      process.exitCode = previousExitCode;
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      log.mockRestore();
      error.mockRestore();
    }
  }
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/server/cli/main.ts", "session", ...args],
      { env: { ...process.env, AGENT_HUB_URL: "http://127.0.0.1:1", ...env } },
    );
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}
const reply = (res: ServerResponse, value: unknown, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
};

it("rejects invalid arguments without I/O", () => {
  for (const { category, cases } of [
    {
      category: "pagination",
      cases: [
        ["inspect", "id", "--after", "-1"],
        ["inspect", "id", "--limit", "1001"],
      ],
    },
    {
      category: "message input",
      cases: [
        ["send", "id"],
        ["send", "id", "--stdin", "--message", "x"],
      ],
    },
    {
      category: "command-specific options",
      cases: [
        ["keys", "id", "interrupt"],
        ["resume", "id", "--agent", "other"],
      ],
    },
    {
      category: "server origins",
      cases: [
        ["list", "--url", "ftp://example.com"],
        ["list", "--url", "https://user:password@example.com"],
      ],
    },
    {
      category: "creation metadata",
      cases: [
        ["create", "--project", "/tmp", "--task", "Fix </user_shell_command> parsing"],
        ["create", "--project", "/tmp", "--cwd", ""],
      ],
    },
  ]) {
    for (const args of cases) {
      const label = `${category}: ${JSON.stringify(args)}`;
      expect(() => parseSessionArguments(args), label).toThrow(CommandError);
      expect(() => parseSessionArguments(args), label).toThrow(
        expect.objectContaining({ code: "invalid_arguments" }),
      );
    }
  }
});

it("rejects invalid arguments without requests and writes human diagnostics to stderr", async () => {
  let requests = 0;
  const base = await serve((_req, res) => {
    requests++;
    res.end();
  });
  const result = await cli(["list", "extra"], "", { AGENT_HUB_URL: base });
  expect(result.code).toBe(1);
  expect(requests).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Invalid session command arguments");
});
it("defaults to the main listener and preserves URL override precedence", () => {
  const origin = (args: string[], environmentUrl?: string) => {
    const parsed = parseSessionArguments(args, environmentUrl);
    return parsed.help ? undefined : parsed.base.origin;
  };
  expect(origin(["list"])).toBe("http://127.0.0.1:4173");
  expect(origin(["list"], "http://localhost:5000")).toBe("http://localhost:5000");
  expect(origin(["list", "--url", "http://localhost:6000"], "http://localhost:5000")).toBe(
    "http://localhost:6000",
  );
});

it("parses valid session options and help without I/O", () => {
  const parsed = parseSessionArguments(
    ["inspect", "opaque-native-id", "--limit", "1000", "--after", "0"],
    "http://localhost:4173",
  );
  expect(parsed).toMatchObject({
    help: false,
    command: "inspect",
    id: "opaque-native-id",
    seconds: 15,
    values: { limit: "1000", after: "0" },
  });
  expect(parsed.help ? undefined : parsed.base.origin).toBe("http://localhost:4173");
  expect(parseSessionArguments(["--help", "unknown"]).help).toBe(true);
});

it("supports HTTPS with an extra CA and rejects untrusted certificates by default", async () => {
  let requests = 0;
  const base = await serve((req, res) => {
    requests++;
    expect(req.url).toBe("/api/v1/sessions");
    reply(res, { agents: [], projects: [], sessions: [] });
  }, true);
  const untrusted = await cli(["list", "--url", base, "--json"], "", {
    NODE_EXTRA_CA_CERTS: "",
    NODE_TLS_REJECT_UNAUTHORIZED: "1",
  });
  expect(untrusted.code).toBe(1);
  expect(JSON.parse(untrusted.stdout).error.code).toBe("query_failed");
  expect(requests).toBe(0);

  const directory = await createTempDirectory("ahub-cli-ca-");
  const caPath = resolve(directory, "ca.pem");
  await writeFile(caPath, TEST_CA);
  const trusted = await cli(["list", "--url", base, "--json"], "", {
    NODE_EXTRA_CA_CERTS: caPath,
    NODE_TLS_REJECT_UNAUTHORIZED: "1",
  });
  expect(trusted.stderr).toBe("");
  expect(trusted.code).toBe(0);
  expect(JSON.parse(trusted.stdout).sessions).toEqual([]);
  expect(requests).toBe(1);
});

it("uses explicit URL over the environment and filters by associated project", async () => {
  const base = await serve((req, res) => {
    expect(req.url).toBe("/api/v1/sessions");
    reply(res, {
      agents: [],
      revision: "private",
      projects: [{ directory: "/project" }],
      sessions: [
        {
          id: "yes",
          sourceId: "native/list-id",
          projectDirectory: "/project",
          title: "Title",
          status: "normal",
          agent: "work",
          updatedAt: null,
        },
        { id: "no", projectDirectory: "/other-project" },
      ],
    });
  });
  const result = await cli(["list", "--project", "/project", "--url", base, "--json"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout).sessions).toEqual([
    {
      id: "yes",
      nativeSessionId: "native/list-id",
      title: "Title",
      status: "normal",
      agent: "work",
      projectDirectory: "/project",
      updatedAt: null,
    },
  ]);
  expect((await cli(["list", "--json"], "", { AGENT_HUB_URL: base })).code).toBe(0);
});

it("requires idle for send and keys unless forced, leaving interrupt and handoff unchanged", async () => {
  const seen: { url: string; body: unknown }[] = [];
  const base = await serve((req, res, body) => {
    seen.push({ url: req.url!, body });
    res.writeHead(204);
    res.end();
  });
  for (const args of [
    ["send", "id", "--stdin"],
    ["keys", "id", "up", "enter"],
    ["send", "id", "--stdin", "--force"],
    ["send", "id", "--message", "forced", "--force"],
    ["keys", "id", "up", "enter", "--force"],
    ["interrupt", "id"],
    ["handoff", "id"],
  ]) {
    expect((await cli([...args, "--url", base, "--json"], "hello\n")).code).toBe(0);
  }
  expect(seen).toEqual([
    { url: "/api/v1/sessions/id/messages", body: { message: "hello\n", requireIdle: true } },
    { url: "/api/v1/sessions/id/keys", body: { keys: ["up", "enter"], requireIdle: true } },
    { url: "/api/v1/sessions/id/messages", body: { message: "hello\n", requireIdle: false } },
    { url: "/api/v1/sessions/id/messages", body: { message: "forced", requireIdle: false } },
    { url: "/api/v1/sessions/id/keys", body: { keys: ["up", "enter"], requireIdle: false } },
    { url: "/api/v1/sessions/id/keys", body: { keys: ["interrupt"] } },
    { url: "/api/v1/sessions/id/handoff-pane-binding", body: {} },
  ]);
});

it("guards only a slash at the start of send input unless forced", () => {
  for (const message of ["/help", "/help\ntext"]) {
    expect(() => validateSendMessage(message)).toThrow(
      expect.objectContaining({
        code: "invalid_arguments",
        message: expect.stringContaining("--force"),
      }),
    );
    expect(validateSendMessage(message, true)).toBe(message);
  }
  for (const message of [
    "$skill",
    "$skill\ntext",
    "text\n/help\n$skill",
    " /help",
    "\n/help",
    "\n$skill",
    "text / $",
  ]) {
    expect(validateSendMessage(message)).toBe(message);
  }
});

it("validates and sends input via --message and --stdin", async () => {
  const seen: unknown[] = [];
  const base = await serve((_req, res, body) => {
    seen.push(body);
    res.writeHead(204);
    res.end();
  });
  const message = "/help\ntext";
  for (const source of ["--message", "--stdin"]) {
    seen.length = 0;
    const send = (...flags: string[]) =>
      cli(
        [
          "send",
          "id",
          source,
          ...(source === "--message" ? [message] : []),
          ...flags,
          "--url",
          base,
          "--json",
        ],
        source === "--stdin" ? message : "",
      );

    const blocked = await send();
    expect(blocked.code, source).toBe(1);
    expect(JSON.parse(blocked.stdout), source).toMatchObject({
      error: { code: "invalid_arguments", message: expect.stringContaining("--force") },
    });
    expect(seen, source).toEqual([]);
    expect((await send("--force")).code, source).toBe(0);
    expect(seen, source).toEqual([{ message, requireIdle: false }]);
  }
});

it("sends 256 KiB through stdin and rejects larger messages before submission", async () => {
  const seen: unknown[] = [];
  const base = await serve((_req, res, body) => {
    seen.push(body);
    res.writeHead(204);
    res.end();
  });
  const message = "a".repeat(256 * 1024);
  const args = ["send", "id", "--stdin", "--url", base, "--json"];
  expect((await cli(args, message)).code).toBe(0);
  expect(seen).toEqual([{ message, requireIdle: true }]);
  expect((await cli(args, message + "a")).code).toBe(1);
  const oversized = await cli(args, "a".repeat(512 * 1024 + 1));
  expect(oversized.code).toBe(1);
  expect(oversized.stdout).toContain("Message exceeds 256 KiB");
  expect(seen).toHaveLength(1);
});

it("waits for lifecycle completion and launch idle, mapping only public results", async () => {
  let submits = 0,
    inspections = 0;
  const base = await serve((req, res, body) => {
    if (req.method === "POST") {
      submits++;
      expect(body).toMatchObject({
        projectDirectory: "/project",
        workingDirectory: resolve("relative-working"),
        agent: "second",
        worktree: true,
        permissionMode: "default",
      });
      expect(body.requestId).toBeTruthy();
      reply(
        res,
        {
          operationId: "secret-operation",
          target: {
            socketPath: "/tmp/socket",
            sessionName: "ahub-00000000-0000-0000-0000-000000000007",
          },
          status: "pending",
        },
        202,
      );
    } else if (req.url === "/api/v1/operations/secret-operation")
      reply(res, {
        status: "succeeded",
        sessionId: "session",
        operationId: "secret-operation",
        attachCommand: "secret-command",
      });
    else {
      inspections++;
      reply(res, {
        session: { id: "session", sourceId: "native/create-id", status: "live" },
        interaction: {
          supported: true,
          state: "connected",
          activity: inspections > 1 ? "idle" : "working",
        },
      });
    }
  });
  const result = await cli([
    "create",
    "--project",
    "/project",
    "--cwd",
    "relative-working",
    "--agent",
    "second",
    "--worktree",
    "--url",
    base,
    "--json",
  ]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    sessionId: "session",
    nativeSessionId: "native/create-id",
    status: "succeeded",
    tmux: { socketPath: "/tmp/socket", sessionName: "ahub-00000000-0000-0000-0000-000000000007" },
  });
  expect(result.stdout + result.stderr).not.toContain("secret");
  expect(submits).toBe(1);
  expect(inspections).toBe(2);
});

it("distinguishes failures from unknown writes and never retries or cancels", async () => {
  let writes = 0;
  const base = await serve((req, _res) => {
    if (req.method === "POST") {
      writes++;
      req.socket.destroy();
    } else req.socket.destroy();
  });
  expect((await cli(["inspect", "id", "--url", base, "--json"])).code).toBe(1);
  const result = await cli(["send", "id", "--message", "hello", "--url", base, "--json"]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stdout).error.code).toBe("operation_result_unknown");
  expect(writes).toBe(1);
  const failed = await serve((_req, res) =>
    reply(res, { status: "failed", error: "secret-operation", operationId: "secret" }, 202),
  );
  const failure = await cli(["exit", "id", "--url", failed, "--json"]);
  expect(failure.code).toBe(1);
  expect(JSON.parse(failure.stdout).error.message).toBe("secret-operation");
  expect(JSON.parse(failure.stdout).error.operationId).toBeUndefined();
});

it("wires backend query errors to the JSON result and exit status", async () => {
  const base = await serve((_req, res) =>
    reply(
      res,
      { error: { code: "operation_result_unknown", message: "The tmux operation timed out" } },
      504,
    ),
  );
  const result = await cli(["terminal", "id", "--url", base, "--json"]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout)).toEqual({
    error: { code: "request_failed", message: "The tmux operation timed out" },
  });
});

it("applies one deadline to polling without resubmitting the mutation", async () => {
  const seen: string[] = [];
  const base = await serve((req, res) => {
    seen.push(req.method!);
    reply(res, { operationId: "secret", status: "pending" }, req.method === "POST" ? 202 : 200);
  });
  const result = await cli(["archive", "id", "--url", base, "--timeout", "0.7", "--json"]);
  expect(result.code).toBe(2);
  expect(seen.filter((method) => method !== "GET")).toEqual(["POST"]);
  expect(seen).toContain("GET");
});

it("renders human output and sends human diagnostics to stderr", async () => {
  const base = await serve((req, res) => {
    if (req.url?.endsWith("/terminal"))
      reply(res, {
        content: "current screen",
        capturedAt: "2026-10-29T00:00:00Z",
        truncated: true,
      });
    else
      reply(res, {
        agents: [{ nickname: "work", runtimeName: "Codex" }],
        projects: [{ directory: "/project" }],
        sessions: [
          { id: "id", status: "live", agent: "work", projectDirectory: "/project", title: "Title" },
        ],
      });
  });
  const list = await cli(["list", "--url", base]);
  expect(list.code).toBe(0);
  expect(list.stdout).toContain("id  live    work   /project  Title");
  expect((await cli(["terminal", "id", "--url", base])).stdout).toContain(
    "(truncated)\ncurrent screen",
  );
  const failure = await cli(["keys", "id", "unsupported"]);
  expect(failure.code).toBe(1);
  expect(failure.stdout).toBe("");
  expect(failure.stderr).toContain("Unsupported key");
});

// Input and terminal routes are covered above; child-specific coverage stays on reads and lifecycle operations.
it("uses child IDs directly without catalog requests", async () => {
  const seen: string[] = [];
  const base = await serve((req, res, body) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url?.includes("/messages"))
      reply(res, {
        session: {
          id: "child",
          title: "Child",
          status: "live",
          origin: { sourceType: "codex", runtimeName: "Codex", agent: "work" },
          resume: { allowed: false, reason: "Session is already live" },
          workingDirectory: null,
          projectDirectory: null,
          createdAt: null,
          updatedAt: null,
        },
        interaction: {
          supported: true,
          state: "connected",
          activity: "idle",
          supersededBySessionId: null,
          attachCommand: "private",
        },
        items: [],
        revision: "state",
        total: 0,
      });
    else if (req.url === "/api/v1/sessions") {
      expect(body.resumeSessionId).toBe("child");
      reply(res, { status: "succeeded", sessionId: "child" });
    } else reply(res, { status: "succeeded", sessionId: "child" });
  });
  for (const { args, requests } of [
    { args: ["inspect", "child"], requests: ["GET /api/v1/sessions/child/messages?limit=10"] },
    { args: ["exit", "child"], requests: ["POST /api/v1/sessions/child/exit"] },
    { args: ["archive", "child"], requests: ["POST /api/v1/sessions/child/archive"] },
    { args: ["delete", "child"], requests: ["DELETE /api/v1/sessions/child"] },
    {
      args: ["resume", "child"],
      requests: ["POST /api/v1/sessions", "GET /api/v1/sessions/child/messages?limit=1"],
    },
  ]) {
    seen.length = 0;
    const context = JSON.stringify(args);
    const result = await cli([...args, "--url", base, "--json"]);
    expect(result.code, context).toBe(0);
    expect(result.stdout, context).not.toContain("private");
    expect(result.stdout, context).not.toContain("parent");
    expect(seen, context).toEqual(requests);
  }
});

it("uses command-specific timeout defaults and validates explicit overrides", () => {
  for (const { args, seconds } of [
    { args: ["list"], seconds: 15 },
    { args: ["inspect", "id", "--follow"], seconds: 30 },
    { args: ["exit", "id"], seconds: 45 },
    { args: ["archive", "id"], seconds: 45 },
    { args: ["delete", "id"], seconds: 45 },
    { args: ["create", "--project", "/project"], seconds: 60 },
    { args: ["create", "--project", "/project", "--worktree"], seconds: 120 },
    { args: ["resume", "id"], seconds: 60 },
  ]) {
    const context = JSON.stringify(args);
    expect(parseSessionArguments(args), context).toMatchObject({ seconds });
    expect(parseSessionArguments([...args, "--timeout", "2"]), context).toMatchObject({
      seconds: 2,
    });
    expect(() => parseSessionArguments([...args, "--timeout", "0"]), context).toThrow(
      "timeout must be a positive number",
    );
  }
});

it("rejects unsupported follow options and invalid follow counts", () => {
  for (const options of [
    ["--interval", "1"],
    ["--follow", "--interval", "0"],
    ["--follow", "--count", "1.5"],
  ]) {
    expect(
      () => parseSessionArguments(["inspect", "id", ...options]),
      JSON.stringify(options),
    ).toThrow();
  }
});

it("retains launch target on timeout without retry or cancellation", async () => {
  let writes = 0;
  const base = await serve((req, res) => {
    if (req.method === "POST") writes++;
    reply(res, {
      operationId: "private",
      status: "pending",
      target: {
        socketPath: "/tmp/socket",
        sessionName: "ahub-00000000-0000-0000-0000-000000000007",
      },
    });
  });
  const result = await cli([
    "create",
    "--project",
    "/project",
    "--timeout",
    "0.1",
    "--json",
    "--url",
    base,
  ]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stdout).error).toMatchObject({
    sessionId: null,
    tmux: { socketPath: "/tmp/socket", sessionName: "ahub-00000000-0000-0000-0000-000000000007" },
  });
  expect(result.stdout).not.toContain("private");
  expect(writes).toBe(1);
});

it("keeps launch diagnostics when readiness never reaches idle", async () => {
  let writes = 0;
  const base = await serve((req, res) => {
    if (req.method === "POST") {
      writes++;
      reply(res, {
        status: "succeeded",
        sessionId: "id",
        target: {
          socketPath: "/tmp/socket",
          sessionName: "ahub-00000000-0000-0000-0000-000000000007",
        },
        operationId: "private",
      });
    } else
      reply(res, {
        session: { id: "id", status: "live" },
        interaction: { supported: true, state: "connected", activity: "working" },
      });
  });
  const result = await cli(["resume", "id", "--timeout", "0.1", "--json", "--url", base]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stdout).error).toMatchObject({
    sessionId: "id",
    tmux: { socketPath: "/tmp/socket", sessionName: "ahub-00000000-0000-0000-0000-000000000007" },
  });
  expect(writes).toBe(1);
});

it("stops follow normally on SIGINT without mutating the session", async () => {
  const methods: string[] = [];
  let read!: () => void;
  const received = new Promise<void>((resolve) => {
    read = resolve;
  });
  const base = await serve((req, _res) => {
    methods.push(req.method!);
    read();
  });
  const child = spawn(process.execPath, [
    "--import",
    "tsx",
    "src/server/cli/main.ts",
    "session",
    "inspect",
    "id",
    "--follow",
    "--url",
    base,
    "--json",
  ]);
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const stopped = new Promise<number | null>((resolve) => child.on("close", resolve));
  await received;
  child.kill("SIGINT");
  expect(await stopped).toBe(0);
  expect(methods).toEqual(["GET"]);
  expect(stdout + stderr).toBe("");
});

it("prints a follow error as a separate NDJSON line without retry", async () => {
  let reads = 0;
  const base = await serve((_req, res) => {
    reads++;
    if (reads === 1)
      reply(res, {
        session: { id: "id", origin: {}, resume: {} },
        interaction: { supported: false },
        items: [],
        revision: "state",
        total: 0,
      });
    else reply(res, { error: { message: "Backend unavailable" } }, 503);
  });
  const result = await cli(["inspect", "id", "--follow", "--url", base, "--json"]);
  expect(result.code).toBe(1);
  const lines = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(lines).toHaveLength(2);
  expect(lines[1].error.message).toBe("Backend unavailable");
  expect(reads).toBe(2);
});

it("follows input hints, answers and idle changes in JSON and text modes", async () => {
  let reads = 0;
  const paths: string[] = [];
  const inputEvents = [
    {
      kind: "user_input",
      stage: "request",
      callId: "private-call",
      questions: [
        {
          id: "private-question",
          header: "Implementation",
          question: "Which approach?",
          options: [{ label: "Minimal", description: "Fix the current issue" }],
        },
      ],
    },
    {
      kind: "user_input",
      stage: "response",
      callId: "private-call",
      outcome: "answered",
      answers: [{ questionId: "private-question", answers: ["Selected"] }],
    },
  ];
  const base = await serve((req, res) => {
    paths.push(req.url!);
    const page = ++reads;
    const record = { id: `record-${page}`, ordinal: page, timestamp: null };
    const event = inputEvents[page - 1];
    reply(res, {
      session: { id: "id", origin: {}, resume: {} },
      interaction: {
        supported: true,
        state: "connected",
        activity: page === 1 ? "working" : "idle",
      },
      items: event ? [{ ...record, ...event }] : [],
      revision: "state",
      total: 2,
    });
  });
  for (const json of [true, false]) {
    reads = 0;
    paths.length = 0;
    const result = await cli([
      "inspect",
      "id",
      "--follow",
      "--count",
      "2",
      "--url",
      base,
      ...(json ? ["--json"] : []),
    ]);
    expect(result.code).toBe(0);
    expect(paths).toEqual([
      "/api/v1/sessions/id/messages?limit=10",
      "/api/v1/sessions/id/messages?limit=10&after=1",
      "/api/v1/sessions/id/messages?limit=10&after=2&wait=true&revision=state",
    ]);
    expect(result.stdout).toContain("session terminal id");
    expect(result.stdout).toContain("Selected");
    expect(result.stdout).toContain("Which approach?");
    expect(result.stdout).toContain("Minimal");
    expect(result.stdout).toContain("Fix the current issue");
    for (const hidden of ["private-call", "private-question", "callId", "questionId"])
      expect(result.stdout).not.toContain(hidden);
    if (json) {
      const pages = result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(pages).toHaveLength(2);
      expect(pages[0].total).toBe(2);
      expect(pages[1].interaction.activity).toBe("idle");
      expect(pages[1].items[0].answers).toEqual(["Selected"]);
    } else {
      expect(result.stdout).toContain("Activity: working");
      expect(result.stdout).toContain("Activity: idle");
      expect(result.stdout).toContain("- Selected");
    }
  }
});

it("filters archived sessions based on --all", async () => {
  const base = await serve((_req, res) => {
    reply(res, {
      agents: [],
      projects: [],
      sessions: [
        { id: "normal", status: "normal", projectDirectory: "/project" },
        { id: "live", status: "live", projectDirectory: "/project" },
        { id: "archived", status: "archived", projectDirectory: "/project" },
        { id: "other", status: "archived", projectDirectory: "/other" },
      ].map((session) => ({ title: session.id, agent: "default", updatedAt: null, ...session })),
    });
  });
  for (const include of [false, true]) {
    const args = ["list", "--url", base, "--project", "/project", ...(include ? ["--all"] : [])];
    const json = await cli([...args, "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout).sessions.map((s: { id: string }) => s.id)).toEqual(
      include ? ["normal", "live", "archived"] : ["normal", "live"],
    );
    const text = await cli(args);
    expect(text.code).toBe(0);
    expect(text.stdout.includes("archived")).toBe(include);
  }
});

it("rejects all outside list", () => {
  expect(() => parseSessionArguments(["inspect", "id", "--all"])).toThrow();
});

it("recovers an out-of-range --after or --before cursor once", async () => {
  const paths: string[] = [];
  const base = await serve((req, res) => {
    paths.push(req.url!);
    if (paths.length === 1 || req.url?.includes("/stale/"))
      reply(res, { error: { code: "ordinal_out_of_range", message: "rewritten" } }, 400);
    else
      reply(res, {
        session: { id: "id", origin: {}, resume: {} },
        interaction: { supported: false },
        items: [],
        total: 0,
        revision: "state",
      });
  });
  for (const [cursor, recoveryQuery] of [
    ["after", "&after=0"],
    ["before", ""],
  ] as const) {
    paths.length = 0;
    const result = await cli(["inspect", "id", `--${cursor}`, "99", "--url", base, "--json"]);
    expect(result.code, cursor).toBe(0);
    expect(paths, cursor).toEqual([
      `/api/v1/sessions/id/messages?limit=10&${cursor}=99`,
      `/api/v1/sessions/id/messages?limit=10${recoveryQuery}`,
    ]);
  }
  paths.length = 0;
  const result = await cli(["inspect", "stale", "--after", "99", "--url", base]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("inspect without --after or --before");
  expect(paths).toHaveLength(2);
});

it("rejects --before with --after or --follow", () => {
  for (const flags of [["--after", "0"], ["--follow"]]) {
    expect(
      () => parseSessionArguments(["inspect", "id", "--before", "2", ...flags]),
      JSON.stringify(flags),
    ).toThrow(CommandError);
  }
});

it("rejects invalid permission flags", () => {
  for (const flags of [
    ["--permission-mode", "invalid"],
    ["--yolo", "--permission-mode", "default"],
    ["--yolo", "--permission-mode", "auto"],
    ["--yolo", "--permission-mode", "yolo"],
  ]) {
    for (const args of [
      ["create", "--project", "/project"],
      ["resume", "id"],
    ]) {
      expect(
        () => parseSessionArguments([...args, ...flags]),
        JSON.stringify([...args, ...flags]),
      ).toThrow(CommandError);
    }
  }
});

it("sends the requested permission mode for create and resume", async () => {
  const seen: unknown[] = [];
  const base = await serve((_req, res, body) => {
    seen.push(body);
    reply(res, { status: "failed", error: "stop after submission" });
  });
  for (const [flags, permissionMode] of [
    [[], "default"],
    [["--permission-mode", "default"], "default"],
    [["--permission-mode", "auto"], "auto"],
    [["--permission-mode", "yolo"], "yolo"],
    [["--yolo"], "yolo"],
  ] as const) {
    seen.length = 0;
    const context = JSON.stringify(flags);
    for (const args of [
      ["create", "--project", "/project"],
      ["resume", "id"],
    ]) {
      await cli([...args, ...flags, "--url", base, "--json"]);
    }
    expect(seen, context).toHaveLength(2);
    for (const body of seen) {
      expect(body, context).toMatchObject({ permissionMode });
    }
  }
});

it("normalizes project and working paths consistently without expanding shell variables", () => {
  for (const [input, expected] of [
    ["~/project with spaces", join(homedir(), "project with spaces")],
    [" ./relative project ", resolve("relative project")],
    ["/absolute/project", "/absolute/project"],
    ["$HOME/project", resolve("$HOME/project")],
  ]) {
    expect(
      parseSessionArguments(["create", "--project", input, "--cwd", input]),
      JSON.stringify([input, expected]),
    ).toMatchObject({
      values: { project: expected, cwd: expected },
    });
    expect(
      parseSessionArguments(["list", "--project", input]),
      JSON.stringify([input, expected]),
    ).toMatchObject({
      values: { project: expected },
    });
  }
});
