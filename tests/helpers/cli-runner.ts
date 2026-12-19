import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";

import { vi } from "vitest";

import { cleanupAfterEach } from "./cleanup.js";

export interface CliResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export async function captureCliOutput(
  run: () => Promise<void>,
  env: Record<string, string | undefined> = {},
): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  const log = vi.spyOn(console, "log").mockImplementation((...parts) => {
    stdout += `${parts.map(String).join(" ")}\n`;
  });
  const error = vi.spyOn(console, "error").mockImplementation((...parts) => {
    stderr += `${parts.map(String).join(" ")}\n`;
  });
  const previousExitCode = process.exitCode;
  const previousEnv = new Map<string, string | undefined>();
  process.exitCode = 0;
  for (const [key, value] of Object.entries(env)) {
    previousEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await run();
    return {
      code: Number(process.exitCode ?? 0),
      stdout,
      stderr,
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

export function runCliSubprocess(
  args: string[],
  options: { stdin?: string; env?: Record<string, string | undefined> } = {},
): Promise<CliResult> {
  return new Promise<CliResult>((done, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/server/cli/main.ts", ...args], {
      env: { ...process.env, ...options.env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");
  });
}

export async function startMockHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: unknown) => void,
  secure?: { readonly cert: string; readonly key: string },
): Promise<string> {
  const listener = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    handler(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
  };
  const server = secure ? createSecureServer(secure, listener) : createServer(listener);
  cleanupAfterEach(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `${secure ? "https" : "http"}://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
