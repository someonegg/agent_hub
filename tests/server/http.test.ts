import { mkdir, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { request as secureRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { SessionReader } from "../../src/server/application/session-reader.js";
import { SessionCatalogService } from "../../src/server/catalog/session-catalog-service.js";
import { LOOPBACK_HOST, type ServerConfig } from "../../src/server/config.js";
import { createApiRouter } from "../../src/server/http/api-router.js";
import { createServer, listenServer, startServer } from "../../src/server/http/create-server.js";
import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import { cleanupAfterEach } from "../helpers/cleanup.js";
import { createTempDirectory } from "../helpers/temp-directories.js";
import {
  TEST_CA,
  TEST_CLIENT_CERTIFICATE,
  TEST_CLIENT_KEY,
  TEST_SERVER_CERTIFICATE,
  TEST_SERVER_KEY,
  TEST_UNTRUSTED_CLIENT_CERTIFICATE,
  TEST_UNTRUSTED_CLIENT_KEY,
} from "../helpers/tls-fixtures.js";

function closeServerAfterEach(server: ReturnType<typeof createServer>) {
  cleanupAfterEach(
    () =>
      new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  return server;
}

function loggedUrlFrom(log: ReturnType<typeof vi.spyOn>): string {
  const match = /http:\/\/\S+/.exec(String(log.mock.calls[0]?.[0] ?? ""));
  expect(match).not.toBeNull();
  return match![0];
}

async function start() {
  const clientDirectory = await createTempDirectory("codex-reader-client-");
  await Promise.all([writeFile(join(clientDirectory, "index.html"), "<h1>trace notebook</h1>")]);
  const config: ServerConfig = {
    host: LOOPBACK_HOST,
    port: 0,
    agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
    clientDirectory,
    tls: { enabled: false },
    interactionEnabled: false,
  };
  const server = createServer(config);
  closeServerAfterEach(server);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK_HOST, resolve));
  const { port } = server.address() as AddressInfo;
  return `http://${LOOPBACK_HOST}:${port}`;
}

async function startWithRepository(
  repository: SessionReader,
  logger: {
    error(message: string, context: { readonly requestId: string; readonly error: unknown }): void;
  },
) {
  const clientDirectory = await createTempDirectory("codex-reader-api-client-");
  await writeFile(join(clientDirectory, "index.html"), "<h1>trace notebook</h1>");
  const config: ServerConfig = {
    host: LOOPBACK_HOST,
    port: 0,
    agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
    clientDirectory,
    tls: { enabled: false },
    interactionEnabled: false,
  };
  const updates = new SessionUpdatesService(repository);
  const catalog = new SessionCatalogService(repository);
  const server = createServer(
    config,
    createApiRouter(
      { sessions: repository, catalog, updates },
      {
        logger,
        requestId: () => "request-fixture",
      },
    ),
    () => {
      catalog.close();
      updates.close();
    },
  );
  closeServerAfterEach(server);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK_HOST, resolve));
  const { port } = server.address() as AddressInfo;
  return `http://${LOOPBACK_HOST}:${port}`;
}

async function rawStatus(base: string, headers: Record<string, string>): Promise<number> {
  const url = new URL(base);
  return await new Promise<number>((resolve, reject) => {
    const outgoing = request(
      {
        host: url.hostname,
        port: url.port,
        path: "/app/",
        headers: { Connection: "close", ...headers },
      },
      (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    outgoing.once("error", reject);
    outgoing.end();
  });
}

async function secureStatus(
  base: string,
  client?: { readonly certificate: string; readonly key: string },
): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const outgoing = secureRequest(
      new URL("/app/", base),
      {
        ca: TEST_CA,
        cert: client?.certificate,
        key: client?.key,
        agent: false,
      },
      (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    outgoing.once("error", reject);
    outgoing.end();
  });
}

async function startSecure(requireClientCertificate: boolean): Promise<string> {
  const directory = await createTempDirectory("codex-reader-tls-");
  const clientDirectory = join(directory, "client");
  const certificatePath = join(directory, "server.pem");
  const privateKeyPath = join(directory, "server-key.pem");
  const certificateAuthorityPath = join(directory, "ca.pem");
  await mkdir(clientDirectory);
  await Promise.all([
    writeFile(join(clientDirectory, "index.html"), "<h1>secure trace notebook</h1>"),
    writeFile(certificatePath, TEST_SERVER_CERTIFICATE),
    writeFile(privateKeyPath, TEST_SERVER_KEY),
    writeFile(certificateAuthorityPath, TEST_CA),
  ]);
  const config: ServerConfig = {
    host: LOOPBACK_HOST,
    port: 0,
    agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
    clientDirectory,
    tls: {
      enabled: true,
      certificatePath,
      privateKeyPath,
      ...(requireClientCertificate ? { certificateAuthorityPath } : {}),
    },
    interactionEnabled: false,
  };
  const server = createServer(config);
  closeServerAfterEach(server);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK_HOST, resolve));
  const { port } = server.address() as AddressInfo;
  return `https://${LOOPBACK_HOST}:${port}`;
}

describe("secure HTTP foundation", () => {
  it("serves install metadata and icons with browser-compatible content types", async () => {
    const server = createServer({
      host: LOOPBACK_HOST,
      port: 0,
      agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
      clientDirectory: resolve("public"),
      tls: { enabled: false },
      interactionEnabled: false,
    });
    closeServerAfterEach(server);
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK_HOST, resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://${LOOPBACK_HOST}:${port}`;
    const response = await fetch(`${origin}/manifest.webmanifest`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    const manifest = await response.json();
    expect(manifest).toMatchObject({
      id: "/",
      start_url: "/app/",
      scope: "/app/",
      display: "standalone",
    });
    const assets = [
      ["/favicon.svg", "image/svg+xml"],
      ["/favicon.ico", "image/vnd.microsoft.icon"],
      ["/apple-touch-icon.png", "image/png"],
      ...manifest.icons.map((icon: { src: string; type: string }) => [icon.src, icon.type]),
    ];
    for (const [path, type] of assets) {
      const asset = await fetch(`${origin}${path}`);
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toBe(type);
      expect((await asset.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  });

  it("rejects the startup promise when the listen address is already in use", async () => {
    const clientDirectory = await createTempDirectory("codex-reader-listen-error-");
    const config: ServerConfig = {
      host: LOOPBACK_HOST,
      port: 0,
      agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
      clientDirectory,
      tls: { enabled: false },
      interactionEnabled: false,
    };
    const occupied = createServer(config);
    const candidate = createServer(config);
    closeServerAfterEach(occupied);
    closeServerAfterEach(candidate);
    await listenServer(occupied, 0, LOOPBACK_HOST);
    const { port } = occupied.address() as AddressInfo;

    await expect(listenServer(candidate, port, LOOPBACK_HOST)).rejects.toMatchObject({
      code: "EADDRINUSE",
    });
  });

  it("serves the unified hub with restrictive headers and no CORS", async () => {
    const base = await start();
    const sessionId = "abcdefghijklmnopqrstuvwx";
    const attachmentId = "00000000-0000-4000-8000-000000000001";
    const query = "?tag=a%2Fb&tag=c+d";
    for (const alias of ["/", "/index.html", "/app"]) {
      for (const method of ["GET", "HEAD"]) {
        const redirect = await fetch(base + alias + query, { method, redirect: "manual" });
        expect(redirect.status).toBe(302);
        expect(redirect.headers.get("location")).toBe("/app/" + query);
      }
    }
    for (const path of [
      `/sessions/${sessionId}`,
      `/sessions/${sessionId}/uploads`,
      `/app/sessions/${sessionId}/uploads`,
      `/app/sessions/${sessionId}/uploads/`,
      `/nodes/local/uploads/${sessionId}`,
      `/nodes/local/uploads/${sessionId}/${attachmentId}/view`,
      `/uploads/${sessionId}/not-a-uuid/view`,
      "/app/nodes/local",
      "/app/nodes/local/",
    ]) {
      expect((await fetch(base + path)).status).toBe(404);
    }
    const response = await fetch(`${base}/app/sessions/${sessionId}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("trace notebook");
    for (const url of [
      `${base}/uploads/${sessionId}`,
      `${base}/uploads/${sessionId}/${attachmentId}/view`,
    ]) {
      const page = await fetch(url);
      expect(page.url).toBe(url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("trace notebook");
    }
    const contentSecurityPolicy = response.headers.get("content-security-policy");
    expect(contentSecurityPolicy).toContain("default-src 'self'");
    expect(contentSecurityPolicy).toContain("font-src 'self' data:");
    expect(contentSecurityPolicy).toContain("img-src 'self' data: blob:");
    expect(contentSecurityPolicy).toContain("style-src 'self'");
    expect(contentSecurityPolicy).toContain("style-src-attr 'unsafe-inline'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    const api = await fetch(`${base}/api/unknown`);
    expect(api.status).toBe(404);
    expect(api.headers.get("content-type")).toContain("application/json");
    expect(api.headers.get("content-security-policy")).toBeNull();
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fetch(`${base}/unknown`)).status).toBe(404);
  });

  it("does not serve a static-file symlink whose target is outside the client root", async () => {
    const clientDirectory = await createTempDirectory("codex-reader-client-root-");
    const outsideDirectory = await createTempDirectory("codex-reader-client-outside-");
    await writeFile(join(clientDirectory, "index.html"), "hub");
    await writeFile(join(outsideDirectory, "secret.txt"), "STATIC_ESCAPE_CANARY");
    await symlink(join(outsideDirectory, "secret.txt"), join(clientDirectory, "leak.txt"));
    const server = createServer({
      host: LOOPBACK_HOST,
      port: 0,
      agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
      clientDirectory,
      tls: { enabled: false },
      interactionEnabled: false,
    });
    closeServerAfterEach(server);
    await listenServer(server, 0, LOOPBACK_HOST);
    const { port } = server.address() as AddressInfo;

    const response = await fetch(`http://${LOOPBACK_HOST}:${port}/leak.txt`);

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("STATIC_ESCAPE_CANARY");
  });

  it("serves HTTPS and does not accept plaintext HTTP on the TLS port", async () => {
    const base = await startSecure(false);
    expect(await secureStatus(base)).toBe(200);
    await expect(rawStatus(base.replace("https:", "http:"), {})).rejects.toThrow();
  });

  it("fails startup when TLS credentials are missing or invalid", async () => {
    const directory = await createTempDirectory("codex-reader-invalid-tls-");
    const clientDirectory = join(directory, "client");
    await mkdir(clientDirectory);
    const baseConfig = {
      host: LOOPBACK_HOST,
      port: 0,
      agents: [{ nickname: "default", path: "/unused", adapter: "codex" as const }],
      clientDirectory,
    };

    expect(() =>
      createServer({
        ...baseConfig,
        tls: {
          enabled: true,
          certificatePath: join(directory, "missing-cert.pem"),
          privateKeyPath: join(directory, "missing-key.pem"),
        },
        interactionEnabled: false,
      }),
    ).toThrow();

    const certificatePath = join(directory, "invalid-cert.pem");
    const privateKeyPath = join(directory, "invalid-key.pem");
    await Promise.all([
      writeFile(certificatePath, "not a certificate"),
      writeFile(privateKeyPath, "not a private key"),
    ]);
    expect(() =>
      createServer({
        ...baseConfig,
        tls: { enabled: true, certificatePath, privateKeyPath },
        interactionEnabled: false,
      }),
    ).toThrow();
  });

  it("requires a client certificate signed by the configured CA", async () => {
    const base = await startSecure(true);
    await expect(secureStatus(base)).rejects.toThrow();
    await expect(
      secureStatus(base, {
        certificate: TEST_UNTRUSTED_CLIENT_CERTIFICATE,
        key: TEST_UNTRUSTED_CLIENT_KEY,
      }),
    ).rejects.toThrow();
    expect(
      await secureStatus(base, {
        certificate: TEST_CLIENT_CERTIFICATE,
        key: TEST_CLIENT_KEY,
      }),
    ).toBe(200);
  });

  it("accepts forwarded Host and Origin headers but rejects mutation methods", async () => {
    const base = await start();
    expect(await rawStatus(base, { Host: "reader.example" })).toBe(200);
    expect(
      await rawStatus(base, {
        Host: "reader.example",
        Origin: "https://dashboard.example",
      }),
    ).toBe(200);
    const post = await fetch(base, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("does not let static page routing shadow API routes", async () => {
    const base = await start();
    const response = await fetch(`${base}/api/v1/unknown`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).error.code).toBe("not_found");
  });

  it("applies explicit cache policies to SPA pages, hashed assets, unhashed static files, redirects, and 404s", async () => {
    const clientDirectory = await createTempDirectory("codex-reader-cache-");
    const cacheableImages = {
      "favicon.svg": `<svg><!--${" ".repeat(1024)}--></svg>`,
      "favicon.ico": "favicon.ico",
      "apple-touch-icon.png": "apple-touch-icon.png",
      "icons/icon-192.png": "icons/icon-192.png",
      "startup/750x1334.png": "startup/750x1334.png",
    };
    await Promise.all(
      ["assets", "icons", "startup"].map((dir) => mkdir(join(clientDirectory, dir))),
    );
    await Promise.all([
      writeFile(join(clientDirectory, "index.html"), "<h1>hub</h1>"),
      writeFile(join(clientDirectory, "manifest.webmanifest"), "{}"),
      writeFile(join(clientDirectory, "assets", "app-abc123.js"), "console.log(1);"),
      ...Object.entries(cacheableImages).map(([path, body]) =>
        writeFile(join(clientDirectory, path), body),
      ),
    ]);
    const server = createServer({
      host: LOOPBACK_HOST,
      port: 0,
      agents: [{ nickname: "default", path: "/unused", adapter: "codex" }],
      clientDirectory,
      tls: { enabled: false },
      interactionEnabled: false,
    });
    closeServerAfterEach(server);
    await listenServer(server, 0, LOOPBACK_HOST);
    const { port } = server.address() as AddressInfo;
    const base = `http://${LOOPBACK_HOST}:${port}`;

    const redirect = await fetch(base + "/", { redirect: "manual" });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("content-security-policy")).toBeNull();
    expect(redirect.headers.get("cache-control")).toBe("private, no-store");

    const spa = await fetch(`${base}/app/`);
    expect(spa.status).toBe(200);
    expect(spa.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(spa.headers.get("cache-control")).toBe("private, no-store");

    const asset = await fetch(`${base}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-security-policy")).toBeNull();
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    for (const [path, body] of Object.entries(cacheableImages)) {
      const url = `${base}/${path}`;
      const compressible = path === "favicon.svg";
      const image = await fetch(url);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-security-policy")).toBeNull();
      expect(image.headers.get("cache-control")).toBe("public, max-age=86400");
      const tag = image.headers.get("etag") ?? "";
      expect(tag).toMatch(/^W\//);
      expect(await image.text()).toBe(body);

      for (const encoding of compressible ? ["identity", "gzip"] : ["identity"]) {
        const unchanged = await fetch(url, {
          headers: { "If-None-Match": tag, "Accept-Encoding": encoding },
        });
        expect(unchanged.status).toBe(304);
        expect(unchanged.headers.get("etag")).toBe(tag);
        expect(unchanged.headers.get("cache-control")).toBe("public, max-age=86400");
        expect(unchanged.headers.get("vary")).toBe(compressible ? "Accept-Encoding" : null);
        for (const header of ["content-type", "content-encoding", "content-length"])
          expect(unchanged.headers.get(header)).toBeNull();
        expect(await unchanged.text()).toBe("");
      }
    }

    const original = await fetch(`${base}/favicon.svg`, { method: "HEAD" });
    await writeFile(join(clientDirectory, "favicon.svg"), "<svg>updated</svg>");
    const updated = await fetch(`${base}/favicon.svg`, {
      headers: { "If-None-Match": original.headers.get("etag") ?? "" },
    });
    expect(updated.status).toBe(200);
    expect(updated.headers.get("etag")).not.toBe(original.headers.get("etag"));
    expect(await updated.text()).toBe("<svg>updated</svg>");

    const escapedAsset = await fetch(`${base}/assets/%2e%2e/manifest.webmanifest`);
    expect(escapedAsset.status).toBe(200);
    expect(escapedAsset.headers.get("content-security-policy")).toBeNull();
    expect(escapedAsset.headers.get("cache-control")).toBe("no-cache");
    expect(escapedAsset.headers.get("etag")).toBeNull();

    const missingAsset = await fetch(`${base}/assets/missing.js`);
    expect(missingAsset.status).toBe(404);
    expect(missingAsset.headers.get("content-security-policy")).toBeNull();
    expect(missingAsset.headers.get("cache-control")).toBe("private, no-store");
  });

  it("logs internal API failures and returns only an opaque request ID", async () => {
    const failure = new Error("PRIVATE_INTERNAL_FAILURE");
    const fail = async (): Promise<never> => {
      throw failure;
    };
    const repository: SessionReader = {
      list: fail,
      getSession: fail,
      messages: async () => null,
      readMessages: async () => null,
      getInteractionSession: fail,
      refresh: fail,
    };
    const logger = { error: vi.fn() };
    const base = await startWithRepository(repository, logger);

    const response = await fetch(`${base}/api/v1/sessions`);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      error: {
        code: "internal_error",
        message: "The local session reader could not complete the request",
        requestId: "request-fixture",
      },
    });
    expect(JSON.stringify(body)).not.toContain(failure.message);
    expect(logger.error).toHaveBeenCalledWith("Session API request failed", {
      requestId: "request-fixture",
      error: failure,
    });
  });
});

it("serves an optional HTTP listener on the configured host and closes shared services once", async () => {
  const clientDirectory = await createTempDirectory("codex-local-http-");
  await writeFile(join(clientDirectory, "index.html"), "local endpoint");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const cleanup = vi.fn();
  const server = closeServerAfterEach(
    await startServer(
      {
        host: LOOPBACK_HOST,
        port: 0,
        localPort: 0,
        localHost: "0.0.0.0",
        agents: [],
        clientDirectory,
        tls: { enabled: false },
        interactionEnabled: false,
      },
      async () => false,
      cleanup,
    ),
  );
  const loggedUrl = loggedUrlFrom(log);
  expect(new URL(loggedUrl).hostname).toBe("0.0.0.0");
  const url = loggedUrl.replace("0.0.0.0", LOOPBACK_HOST);
  log.mockRestore();
  expect(await (await fetch(url, { headers: { connection: "close" } })).text()).toBe(
    "local endpoint",
  );
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(cleanup).toHaveBeenCalledTimes(1);
  await expect(fetch(url)).rejects.toThrow();
});

it("stops both listeners before a pending local response finishes", async () => {
  const clientDirectory = await createTempDirectory("codex-local-shutdown-");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  let finishResponse!: () => void;
  const cleanup = vi.fn();
  const server = closeServerAfterEach(
    await startServer(
      {
        host: LOOPBACK_HOST,
        port: 0,
        localPort: 0,
        agents: [],
        clientDirectory,
        tls: { enabled: false },
        interactionEnabled: false,
      },
      async (_request, response) => {
        response.writeHead(200);
        response.write("pending");
        finishResponse = () => response.end("done");
        return true;
      },
      cleanup,
    ),
  );
  const localUrl = loggedUrlFrom(log);
  log.mockRestore();
  const primaryUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(localUrl, { headers: { connection: "close" } });
  const closed = vi.fn();
  const closing = new Promise<void>((resolve) =>
    server.close(() => {
      closed();
      resolve();
    }),
  );
  try {
    expect(server.listening).toBe(false);
    await expect(fetch(primaryUrl)).rejects.toThrow();
    await expect(fetch(localUrl)).rejects.toThrow();
    expect(closed).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
  } finally {
    finishResponse();
    await response.text();
    await closing;
  }
  expect(closed).toHaveBeenCalledTimes(1);
});
