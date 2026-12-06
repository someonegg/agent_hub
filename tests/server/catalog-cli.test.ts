import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, expect, it, vi } from "vitest";

import { parseCatalogArguments, runCatalogCommand } from "../../src/server/cli/catalog.js";
import { CommandError } from "../../src/server/cli/command-error.js";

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
async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function cli(
  args: [kind: "project" | "agent", ...rest: string[]],
  url = "http://127.0.0.1:1",
) {
  const [kind, ...rest] = args;
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...parts) => {
    stdout.push(parts.map(String).join(" "));
  });
  const error = vi.spyOn(console, "error").mockImplementation((...parts) => {
    stderr.push(parts.map(String).join(" "));
  });
  const previousExitCode = process.exitCode;
  const previousUrl = process.env.AGENT_HUB_URL;
  process.exitCode = 0;
  process.env.AGENT_HUB_URL = url;
  try {
    await runCatalogCommand(kind, rest);
    return {
      code: Number(process.exitCode ?? 0),
      stdout: stdout.length > 0 ? `${stdout.join("\n")}\n` : "",
      stderr: stderr.length > 0 ? `${stderr.join("\n")}\n` : "",
    };
  } finally {
    process.exitCode = previousExitCode;
    if (previousUrl === undefined) delete process.env.AGENT_HUB_URL;
    else process.env.AGENT_HUB_URL = previousUrl;
    log.mockRestore();
    error.mockRestore();
  }
}
function cliSubprocess(args: string[], url = "http://127.0.0.1:1") {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/server/cli/main.ts", ...args], {
      env: { ...process.env, AGENT_HUB_URL: url },
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.end();
  });
}
const projects = [{ directory: "/a/project" }, { directory: "/z/project" }];
const agents = [
  { nickname: "alpha", runtimeName: "claude", management: { archive: false } },
  { nickname: "alpha", runtimeName: "codex", management: { archive: true } },
  { nickname: "beta", runtimeName: "codex" },
];

it("lists projects and agents as sorted text and JSON through the existing API", async () => {
  const requests: string[] = [];
  const url = await serve((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        projects: [projects[1], projects[0], projects[1]],
        agents: [...agents].reverse(),
        sessions: [],
        revision: "1",
      }),
    );
  });
  for (const kind of ["project", "agent"] as const) {
    requests.length = 0;
    const text = await cli([kind, "list", "--url", url]);
    expect(text.code, kind).toBe(0);
    expect(text.stderr, kind).toBe("");
    expect(text.stdout, kind).toBe(
      kind === "project"
        ? "DIRECTORY\n/a/project\n/z/project\n"
        : "NICKNAME  RUNTIME  ARCHIVE\nalpha     claude   false\nalpha     codex    true\nbeta      codex    -\n",
    );
    const json = await cli([kind, "list", "--json"], url);
    expect(json.code, kind).toBe(0);
    expect(json.stderr, kind).toBe("");
    expect(JSON.parse(json.stdout), kind).toEqual(kind === "project" ? projects : agents);
    expect(requests, kind).toEqual(["GET /api/v1/sessions", "GET /api/v1/sessions"]);
  }
});

it("handles catalog help, empty lists and errors", async () => {
  const kind = "project";
  for (const args of [[], ["--help"], ["list", "--help"]]) {
    const result = await cli([kind, ...args]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Usage: ahub-cli ${kind} list`);
  }
  const url = await serve((_req, res) => res.end(JSON.stringify({ projects: [], agents: [] })));
  expect(JSON.parse((await cli([kind, "list", "--json"], url)).stdout)).toEqual([]);
  const invalid = await cli([kind, "list", "--project", "/tmp", "--json"]);
  expect(invalid.code).toBe(1);
  expect(JSON.parse(invalid.stdout).error.code).toBe("invalid_arguments");
  const offline = await cli([kind, "list"]);
  expect(offline.code).toBe(1);
  expect(offline.stderr).toContain("Query failed:");
  const offlineJson = await cli([kind, "list", "--json"]);
  expect(offlineJson.code).toBe(1);
  expect(JSON.parse(offlineJson.stdout).error.code).toBe("query_failed");
  const failureUrl = await serve((_req, res) => {
    res.writeHead(503);
    res.end(JSON.stringify({ error: { message: "Hub unavailable" } }));
  });
  const failure = await cli([kind, "list", "--json"], failureUrl);
  expect(failure.code).toBe(1);
  expect(JSON.parse(failure.stdout).error).toEqual({
    code: "request_failed",
    message: "Hub unavailable",
  });
  const stalledUrl = await serve(() => {});
  const timeout = await cli([kind, "list", "--timeout", "0.05", "--json"], stalledUrl);
  expect(timeout.code).toBe(1);
  expect(JSON.parse(timeout.stdout).error.code).toBe("query_failed");
});

it("rejects invalid catalog arguments", () => {
  for (const { cases } of [
    { category: "positionals", cases: [["create"], ["list", "extra"]] },
    { category: "unknown options", cases: [["list", "--unknown"]] },
    {
      category: "timeout bounds",
      cases: [
        ["list", "--timeout", "0"],
        ["list", "--timeout", "2147484"],
      ],
    },
    { category: "non-origin URLs", cases: [["list", "--url", "http://example.com/path"]] },
  ]) {
    for (const args of cases) {
      expect(() => parseCatalogArguments(args), JSON.stringify(args)).toThrow(CommandError);
      expect(() => parseCatalogArguments(args), JSON.stringify(args)).toThrow(
        expect.objectContaining({ code: "invalid_arguments" }),
      );
    }
  }
});

it("uses the same URL precedence and default timeout as session list", () => {
  const defaults = parseCatalogArguments(["list"]);
  expect(defaults).toMatchObject({ seconds: 15, help: false });
  expect(defaults.help ? undefined : defaults.base.origin).toBe("http://127.0.0.1:4173");
  const environment = parseCatalogArguments(["list"], "https://example.com");
  expect(environment.help ? undefined : environment.base.origin).toBe("https://example.com");
  const override = parseCatalogArguments(
    ["list", "--url", "http://localhost:5000", "--timeout", "2"],
    "https://example.com",
  );
  expect(override).toMatchObject({ seconds: 2 });
  expect(override.help ? undefined : override.base.origin).toBe("http://localhost:5000");
});

it("advertises both commands in top-level help", async () => {
  const result = await cliSubprocess(["--help"]);
  expect(result.stdout).toContain("project   List known project directories");
  expect(result.stdout).toContain("agent     List known agents");
});
