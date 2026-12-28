import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { readdir, readFile, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { isAbsolute, join } from "node:path";

import { WebMOutputFormat } from "mediabunny";
import { describe, expect, it, vi } from "vitest";

import { MAX_PREVIEW_BYTES } from "../../src/server/file-preview.js";
import { HttpRouteError } from "../../src/server/http/request-errors.js";
import { sendJson } from "../../src/server/http/router.js";
import {
  createUploadContentRoutes,
  createUploadRoutes,
} from "../../src/server/http/upload-routes.js";
import {
  uploadDirectory,
  UploadStore,
  type UploadStoreOptions,
} from "../../src/server/uploads/store.js";
import type { UploadAttachment } from "../../src/shared/uploads.js";
import { MAX_UPLOAD_BYTES } from "../../src/shared/uploads.js";
import { cleanupAfterEach } from "../helpers/cleanup.js";
import { recordingSample } from "../helpers/recording.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

const uploadSessionId = "session-one-000000000000";
const uploadApiPath = `/api/v1/sessions/${uploadSessionId}/uploads`;

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
}));

async function* uploadChunks(content: string) {
  yield Buffer.from(content);
}

async function storeFixture(options?: UploadStoreOptions) {
  const root = await createTempDirectory("hub-upload-test-");
  const directory = join(root, "space ' quote", "uploads");
  const store = new UploadStore(directory, options);
  return { store, directory };
}
async function fixture(options?: UploadStoreOptions) {
  const { store, directory } = await storeFixture(options);
  const route = createUploadRoutes(store, {
    getSession: vi
      .fn()
      .mockImplementation(async (id: string) => (id === "missing-0000000000000000" ? null : {})),
  });
  const contentRoute = createUploadContentRoutes(store);
  const server = createServer(async (request, response) => {
    try {
      if (await contentRoute(request, response)) return;
      const url = new URL(request.url!, "http://localhost");
      if (route.matches(url) && (await route.handle(request, response, url))) return;
      sendJson(response, 404, { error: { code: "not_found" } });
    } catch (error) {
      sendJson(response, error instanceof HttpRouteError ? error.status : 500, {
        error: { code: error instanceof HttpRouteError ? error.code : "internal_error" },
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanupAfterEach(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address() as { port: number };
  return { store, directory, origin: `http://127.0.0.1:${address.port}` };
}
describe("uploads", () => {
  it("creates unique absolute paths, preserves content and safe extensions", async () => {
    const { origin, store } = await fixture();
    const results = await Promise.all(
      [
        "../../sample.txt",
        "sample.txt",
        "no-extension",
        "bad.sh!",
        "data.json",
        "data.pending",
        "data.deleting",
      ].map(async (filename) => {
        const response = await fetch(
          `${origin}${uploadApiPath}?filename=${encodeURIComponent(filename)}`,
          { method: "POST", body: "hello\u0000world" },
        );
        expect(response.status).toBe(201);
        const body = (await response.json()) as UploadAttachment;
        expect(body).not.toHaveProperty("attachment");
        const { path } = body;
        expect(isAbsolute(path)).toBe(true);
        expect(await readFile(path, "utf8")).toBe("hello\u0000world");
        return path;
      }),
    );
    expect(new Set(results).size).toBe(7);
    expect(results[0]).toMatch(/[0-9a-f-]{36}\.txt$/);
    expect(results[2]).toMatch(/[0-9a-f-]{36}$/);
    expect(await store.list(uploadSessionId)).toHaveLength(7);
  });

  it("rejects declared oversize and cross-origin requests", async () => {
    const { origin } = await fixture();
    const forbidden = await fetch(`${origin}${uploadApiPath}`, {
      method: "POST",
      headers: { Origin: "https://example.com" },
      body: "data",
    });
    expect(forbidden.status).toBe(403);
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${origin}${uploadApiPath}`,
        { method: "POST", headers: { "Content-Length": MAX_UPLOAD_BYTES + 1 } },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(413);
  });
  it("rejects actual chunked oversize and removes partial files", async () => {
    const { origin, store } = await fixture();
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(`${origin}${uploadApiPath}`, { method: "POST" }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      });
      request.on("error", reject);
      request.write(Buffer.alloc(MAX_UPLOAD_BYTES));
      request.end(Buffer.alloc(1));
    });
    expect(status).toBe(413);
    expect(await store.list(uploadSessionId)).toEqual([]);
  });
  it("removes files when the sender disconnects", async () => {
    const { origin, directory } = await fixture();
    const request = httpRequest(`${origin}${uploadApiPath}`, {
      method: "POST",
    });
    request.on("error", () => undefined);
    request.write("partial");
    try {
      // Do not disconnect until the server has actually opened a partial file.
      await vi.waitFor(async () =>
        expect(
          (await readdir(directory, { recursive: true })).some((name) =>
            /(^|\/)[a-f0-9-]{36}$/.test(name),
          ),
        ).toBe(true),
      );
      request.destroy();
      await vi.waitFor(async () =>
        expect(
          (await readdir(directory, { recursive: true })).filter((name) =>
            /(^|\/)[a-f0-9-]{36}$/.test(name),
          ),
        ).toEqual([]),
      );
    } finally {
      request.destroy();
    }
  });
});

it("returns a storage error without creating an upload when its directory is a file", async () => {
  const { origin, directory } = await fixture();
  // A successful request creates the configured nested directory.
  await fetch(`${origin}${uploadApiPath}`, {
    method: "POST",
    body: "first",
  });
  const { writeFile } = await import("node:fs/promises");
  await rm(directory, { recursive: true });
  await writeFile(directory, "not a directory");
  const response = await fetch(`${origin}${uploadApiPath}`, {
    method: "POST",
    body: "second",
  });
  expect(response.status).toBe(500);
  expect(await readFile(directory, "utf8")).toBe("not a directory");
});

it("removes the partial file when a disk write fails", async () => {
  const writeChunk = vi.fn().mockRejectedValueOnce(new Error("Disk full"));
  const { origin, directory, store } = await fixture({ writeChunk });
  await uploadDirectory(directory);
  const response = await fetch(`${origin}${uploadApiPath}`, {
    method: "POST",
    body: "payload",
  });
  expect(response.status).toBe(500);
  expect(writeChunk).toHaveBeenCalledOnce();
  expect(await store.list(uploadSessionId)).toEqual([]);
});

it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
  "rejects an unwritable upload directory",
  async () => {
    const { origin, directory, store } = await fixture();
    await uploadDirectory(directory);
    const { chmod } = await import("node:fs/promises");
    await chmod(directory, 0o500);
    try {
      const response = await fetch(`${origin}${uploadApiPath}`, {
        method: "POST",
        body: "payload",
      });
      expect(response.status).toBe(500);
      expect(await store.list(uploadSessionId)).toEqual([]);
    } finally {
      await chmod(directory, 0o700);
    }
  },
);

it("requires a known session and isolates content, deletion, and active file types", async () => {
  const { origin, store } = await fixture();
  expect(
    (
      await fetch(`${origin}/api/v1/sessions/missing-0000000000000000/uploads`, {
        method: "POST",
        body: "x",
      })
    ).status,
  ).toBe(404);
  const response = await fetch(
    `${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=active.svg`,
    {
      method: "POST",
      headers: { "Content-Type": "image/svg+xml" },
      body: "<svg/>",
    },
  );
  const attachment = (await response.json()) as UploadAttachment;
  const content = `/uploads/one-00000000000000000/${attachment.id}`;
  expect(
    (await fetch(origin + content.replace("/one-00000000000000000/", "/two-00000000000000000/")))
      .status,
  ).toBe(404);
  const active = await fetch(`${origin}${content}?inline=1`);
  expect(active.headers.get("content-type")).toBe("application/octet-stream");
  expect(active.headers.get("content-disposition")).toMatch(/^attachment;/);
  expect(active.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(active.headers.get("cache-control")).toBe("private, no-store");
  expect((await fetch(origin + content.replace(attachment.id, "..%2F..%2Fsecret"))).status).toBe(
    400,
  );
  const target = `${origin}/api/v1/sessions/one-00000000000000000/uploads/${attachment.id}`;
  expect(
    (await fetch(target, { method: "DELETE", headers: { Origin: "https://evil.example" } })).status,
  ).toBe(403);
  await fetch(target.replace("/one-00000000000000000/", "/two-00000000000000000/"), {
    method: "DELETE",
  });
  expect(await store.get("one-00000000000000000", attachment.id)).not.toBeNull();
  for (let i = 0; i < 2; i++) expect((await fetch(target, { method: "DELETE" })).status).toBe(200);
  expect(await store.list("one-00000000000000000")).toEqual([]);
  expect((await fetch(origin + content)).status).toBe(404);
});

it("restricts upload routes to their supported methods", async () => {
  const { origin } = await fixture();
  for (const [path, method, allowed] of [
    ["/api/v1/sessions/one-00000000000000000/uploads", "DELETE", "GET, POST"],
    [
      "/api/v1/sessions/one-00000000000000000/uploads/00000000-0000-4000-8000-000000000001",
      "POST",
      "GET, DELETE",
    ],
    ["/api/v1/sessions/one-00000000000000000/uploads", "HEAD", "GET, POST"],
    ["/uploads/one-00000000000000000/00000000-0000-4000-8000-000000000001", "DELETE", "GET, HEAD"],
    [
      "/uploads/one-00000000000000000/00000000-0000-4000-8000-000000000001/thumbnail",
      "POST",
      "GET, HEAD",
    ],
  ] as const) {
    const context = `${method} ${path}`;
    const response = await fetch(origin + path, { method });
    expect(response.status, context).toBe(405);
    expect(response.headers.get("allow"), context).toBe(allowed);
    if (method === "HEAD") expect(await response.text(), context).toBe("");
    else
      expect(await response.json(), context).toEqual({
        error: { code: "method_not_allowed", message: "Method not allowed" },
      });
  }
});

it("returns all uploads newest first and persists metadata across restarts", async () => {
  const { origin, directory, store } = await fixture();
  // Seed persisted history; the final upload still exercises the HTTP write path.
  const folder = join(directory, "one-00000000000000000");
  await fs.mkdir(folder, { recursive: true });
  await Promise.all(
    Array.from({ length: 51 }, async (_, i) => {
      const id = randomUUID();
      const attachment: UploadAttachment = {
        id,
        sessionId: "one-00000000000000000",
        filename: "same.png",
        size: 3,
        type: "image/png",
        uploadedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 2))).toISOString(),
        path: join(folder, `${id}.png`),
      };
      await fs.writeFile(attachment.path, "png");
      await fs.writeFile(join(folder, `${id}.meta.json`), JSON.stringify(attachment));
    }),
  );
  expect(
    (
      await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=same.png`, {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: "png",
      })
    ).status,
  ).toBe(201);
  const response = await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads`);
  const history = (await response.json()) as { items: UploadAttachment[] };
  expect(Object.keys(history)).toEqual(["items"]);
  expect(history.items).toHaveLength(52);
  expect(history.items).toEqual(
    [...history.items].sort(
      (a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || b.id.localeCompare(a.id),
    ),
  );
  await store.delete("one-00000000000000000", history.items[0]!.id);
  const restarted = new UploadStore(directory);
  await restarted.initialize();
  expect(await restarted.list("one-00000000000000000")).toEqual(history.items.slice(1));
  expect(await restarted.list("two-00000000000000000")).toEqual([]);
});

it("preserves the registration when marking a deletion fails", async () => {
  const { store } = await storeFixture();
  const attachment = await store.upload(
    "one-00000000000000000",
    "",
    "",
    (async function* () {
      yield Buffer.from("data");
    })(),
  );
  const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Disk unavailable"));
  await expect(store.delete("one-00000000000000000", attachment.id)).rejects.toThrow(
    "Disk unavailable",
  );
  rename.mockRestore();
  expect(await store.get("one-00000000000000000", attachment.id)).toEqual(attachment);
  expect(await readFile(attachment.path, "utf8")).toBe("data");
  await store.delete("one-00000000000000000", attachment.id);
  expect(await store.list("one-00000000000000000")).toEqual([]);
});

it("recovers deletions interrupted at content or tombstone via retry or restart", async () => {
  for (const [step, recovery] of [
    ["content", "retry"],
    ["content", "restart"],
    ["tombstone", "retry"],
    ["tombstone", "restart"],
  ] as const) {
    const context = `${step}:${recovery}`;
    const { origin, directory, store } = await fixture();
    const attachment = (await (
      await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=a.txt`, {
        method: "POST",
        body: "data",
      })
    ).json()) as UploadAttachment;
    const folder = join(attachment.path, "..");
    const tombstone = join(folder, attachment.id + ".meta.deleting");
    const remove = fs.rm;
    const failure = vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
      if (path === (step === "content" ? attachment.path : tombstone))
        throw new Error("Simulated interruption");
      return remove(path, options);
    });
    const target = `${origin}/api/v1/sessions/one-00000000000000000/uploads/${attachment.id}`;
    try {
      expect((await fetch(target, { method: "DELETE" })).status, context).toBe(500);
    } finally {
      failure.mockRestore();
    }
    expect(await store.list("one-00000000000000000"), context).toEqual([]);
    expect(await store.get("one-00000000000000000", attachment.id), context).toBeNull();
    expect(
      (await fetch(`${origin}/uploads/one-00000000000000000/${attachment.id}`)).status,
      context,
    ).toBe(404);
    expect(JSON.parse(await readFile(tombstone, "utf8")), context).toEqual(attachment);
    if (step === "content") expect(await readFile(attachment.path, "utf8"), context).toBe("data");
    else await expect(readFile(attachment.path)).rejects.toMatchObject({ code: "ENOENT" });
    if (recovery === "retry") {
      expect((await fetch(target, { method: "DELETE" })).status, context).toBe(200);
    } else {
      await new UploadStore(directory).initialize();
    }
    expect(await readdir(folder), context).toEqual([]);
    expect((await fetch(target, { method: "DELETE" })).status, context).toBe(200);
  }
});

it("accepts byte streams and recovers interrupted writes without HTTP dependencies", async () => {
  const { store, directory } = await storeFixture();
  async function* chunks() {
    yield new Uint8Array([0, 1]);
    yield new Uint8Array([2, 3]);
  }
  const attachment = await store.upload(
    "one-00000000000000000",
    "bytes.bin",
    "application/octet-stream",
    chunks(),
  );
  expect(attachment.path).toBe(join(directory, "one-00000000000000000", `${attachment.id}.bin`));
  expect(attachment.size).toBe(4);
  expect(await readFile(attachment.path)).toEqual(Buffer.from([0, 1, 2, 3]));
  async function* broken() {
    yield new Uint8Array([4]);
    throw new Error("Stream interrupted");
  }
  await expect(
    store.upload("one-00000000000000000", "partial.bin", "application/octet-stream", broken()),
  ).rejects.toThrow("Stream interrupted");
  expect(await readdir(join(attachment.path, ".."))).toHaveLength(2);
  const folder = join(attachment.path, "..");
  const orphan = "11111111-1111-4111-8111-111111111111";
  await fs.writeFile(join(folder, orphan + ".txt"), "partial");
  await fs.writeFile(join(folder, orphan + ".meta.pending"), "partial");
  await new UploadStore(directory).initialize();
  expect(await readdir(folder)).toHaveLength(2);
  expect(await store.list("one-00000000000000000")).toEqual([attachment]);
});

it("deletes an attachment and accepts new uploads while another upload is unfinished", async () => {
  const { origin, directory, store } = await fixture();
  const attachment = (await (
    await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=old.txt`, {
      method: "POST",
      body: "old",
    })
  ).json()) as UploadAttachment;
  const request = httpRequest(`${origin}/api/v1/sessions/one-00000000000000000/uploads`, {
    method: "POST",
  });
  request.on("error", () => undefined);
  const completed = new Promise<number>((resolve) =>
    request.on("response", (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode!));
    }),
  );
  request.write("partial");
  try {
    await vi.waitFor(async () =>
      expect(
        (await readdir(directory, { recursive: true })).some((name) =>
          /(^|\/)[a-f0-9-]{36}$/.test(name),
        ),
      ).toBe(true),
    );
    let deleted = false;
    const deletion = store.delete("one-00000000000000000", attachment.id).then(() => {
      deleted = true;
    });
    await vi.waitFor(() => expect(deleted).toBe(true));
    await deletion;
    expect(
      (
        await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads`, {
          method: "POST",
          body: "new",
        })
      ).status,
    ).toBe(201);
    request.end("finished");
    expect(await completed).toBe(201);
    expect(await store.list("one-00000000000000000")).toHaveLength(2);
  } finally {
    request.destroy();
  }
});

it("accepts uploads while a single-file deletion is stalled", async () => {
  const { origin, store } = await fixture();
  const attachment = (await (
    await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads`, {
      method: "POST",
      body: "old",
    })
  ).json()) as UploadAttachment;
  const remove = fs.rm;
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const deleting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const lookup = vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === attachment.path) {
      started();
      await stalled;
    }
    return remove(path, options);
  });
  const deletion = store.delete("one-00000000000000000", attachment.id);
  try {
    await deleting;
    expect(
      (
        await fetch(`${origin}/api/v1/sessions/one-00000000000000000/uploads`, {
          method: "POST",
          body: "new",
        })
      ).status,
    ).toBe(201);
  } finally {
    release();
    await deletion;
    lookup.mockRestore();
  }
  expect(await store.list("one-00000000000000000")).toHaveLength(1);
});

it("rejects invalid session IDs at HTTP and storage boundaries", async () => {
  const { origin, store } = await fixture();
  for (const id of ["../outside", "..%2Foutside", "short", "/absolute", "a".repeat(101)]) {
    expect(
      (
        await fetch(`${origin}/api/v1/sessions/${encodeURIComponent(id)}/uploads`, {
          method: "POST",
          body: "x",
        })
      ).status,
      id,
    ).toBe(400);
    expect(
      (await fetch(`${origin}/api/v1/sessions/${encodeURIComponent(id)}/uploads`)).status,
      id,
    ).toBe(400);
    expect(
      (await fetch(`${origin}/uploads/${encodeURIComponent(id)}/${randomUUID()}`)).status,
      id,
    ).toBe(400);
    await expect(store.list(id)).rejects.toThrow("Invalid session ID");
    await expect(store.get(id, randomUUID())).rejects.toThrow("Invalid session ID");
    await expect(store.delete(id, randomUUID())).rejects.toThrow("Invalid session ID");
    await expect(store.cleanup(id)).rejects.toThrow("Invalid session ID");
    await expect(store.upload(id, "file", "text/plain", uploadChunks("x"))).rejects.toThrow(
      "Invalid session ID",
    );
  }
});

it("rejects corrupt metadata fields for reads, deletion and deletion recovery", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const field of ["sessionId", "id", "path", "extension", "size", "uploadedAt"] as const) {
      log.mockClear();
      const { store, directory, origin } = await fixture();
      const id = "one-00000000000000000";
      const attachment = await store.upload(id, "data.txt", "text/plain", uploadChunks("safe"));
      const outside = join(directory, "outside.txt");
      await fs.writeFile(outside, "keep");
      const metadata = join(directory, id, attachment.id + ".meta.json");
      const corruptions = {
        sessionId: { sessionId: "two-00000000000000000" },
        id: { id: randomUUID() },
        path: { path: outside },
        extension: { path: join(directory, id, attachment.id + ".bad!") },
        size: { size: -1 },
        uploadedAt: { uploadedAt: "broken" },
      };
      const broken = { ...attachment, ...corruptions[field] };
      await fs.writeFile(metadata, JSON.stringify(broken));
      await expect(store.get(id, attachment.id)).rejects.toThrow("Corrupt upload metadata");
      await expect(store.list(id)).rejects.toThrow("Corrupt upload metadata");
      await expect(store.delete(id, attachment.id)).rejects.toThrow("Corrupt upload metadata");
      const path = `${origin}/api/v1/sessions/${id}/uploads/${attachment.id}`;
      expect((await fetch(`${origin}/uploads/${id}/${attachment.id}`)).status, field).toBe(500);
      expect((await fetch(path, { method: "DELETE" })).status, field).toBe(500);
      const tombstone = metadata.replace(/\.json$/, ".deleting");
      await fs.rename(metadata, tombstone);
      await new UploadStore(directory).initialize();
      expect(log, field).toHaveBeenCalledWith("Upload recovery failed", expect.any(Error));
      expect(await readFile(outside, "utf8"), field).toBe("keep");
      expect(await readFile(attachment.path, "utf8"), field).toBe("safe");
      expect(JSON.parse(await readFile(tombstone, "utf8")), field).toEqual(broken);
    }
  } finally {
    log.mockRestore();
  }
});

it("rejects folder, metadata, and content symlink escapes", async () => {
  for (const target of ["folder", "metadata", "content"] as const) {
    const { store, directory, origin } = await fixture();
    const id = "one-00000000000000000";
    const attachment = await store.upload(id, "data.txt", "text/plain", uploadChunks("safe"));
    const outside = await createTempDirectory("hub-upload-outside-");
    const metadata = join(directory, id, attachment.id + ".meta.json");
    if (target === "folder") {
      await fs.rename(join(directory, id), join(outside, "session"));
      await fs.symlink(join(outside, "session"), join(directory, id));
    } else {
      const path = target === "metadata" ? metadata : attachment.path;
      const external = join(outside, "keep");
      await fs.rename(path, external);
      await fs.symlink(external, path);
    }
    await expect(store.get(id, attachment.id)).rejects.toThrow("Unsafe upload");
    await expect(store.delete(id, attachment.id)).rejects.toThrow("Unsafe upload");
    const url = `${origin}/api/v1/sessions/${id}/uploads/${attachment.id}`;
    expect((await fetch(`${origin}/uploads/${id}/${attachment.id}`)).status, target).toBe(500);
    expect((await fetch(url, { method: "DELETE" })).status, target).toBe(500);
    if (target === "folder") {
      await expect(store.cleanup(id)).rejects.toThrow("Unsafe upload");
      await expect(store.upload(id, "new.txt", "text/plain", uploadChunks("x"))).rejects.toThrow(
        "Unsafe upload",
      );
      expect(await readFile(join(outside, "session", attachment.id + ".txt"), "utf8"), target).toBe(
        "safe",
      );
    } else {
      expect(await readFile(join(outside, "keep"), "utf8"), target).toBe(
        target === "content" ? "safe" : JSON.stringify(attachment),
      );
    }
  }
});

it("generates small thumbnails after upload and serves cached WebP without changing originals", async () => {
  const sharp = (await import("sharp")).default;
  const { origin, store } = await fixture();
  const original = await sharp({
    create: { width: 1600, height: 1200, channels: 4, background: "#456789" },
  })
    .png()
    .toBuffer();
  const response = await fetch(
    `${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=large.png`,
    {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array(original),
    },
  );
  expect(response.status).toBe(201);
  const attachment = (await response.json()) as UploadAttachment;
  const thumbnailPath = join(attachment.path, "..", attachment.id + ".thumb.webp");
  await vi.waitFor(async () => expect((await readFile(thumbnailPath)).length).toBeGreaterThan(0));
  const url = `${origin}/uploads/${attachment.sessionId}/${attachment.id}`;
  const thumbnail = await fetch(url + "/thumbnail");
  expect(thumbnail.status).toBe(200);
  expect(thumbnail.headers.get("content-type")).toBe("image/webp");
  expect(thumbnail.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(thumbnail.headers.get("cache-control")).toBe("private, max-age=86400");
  const thumbnailHead = await fetch(url + "/thumbnail", { method: "HEAD" });
  expect(thumbnailHead.status).toBe(200);
  expect(await thumbnailHead.text()).toBe("");
  const bytes = Buffer.from(await thumbnail.arrayBuffer());
  expect(await sharp(bytes).metadata()).toMatchObject({ width: 360, height: 270, format: "webp" });
  expect(bytes.length).toBeLessThan(original.length);
  const content = await fetch(`${url}?inline=1`);
  expect(content.status).toBe(200);
  expect(content.headers.get("accept-ranges")).toBe("bytes");
  expect(content.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(content.headers.get("cache-control")).toBe(thumbnail.headers.get("cache-control"));
  expect(content.headers.get("content-disposition")).toMatch(/^inline;/);
  expect(Buffer.from(await content.arrayBuffer())).toEqual(original);
  const partial = await fetch(`${url}?inline=1`, { headers: { Range: "bytes=0-3" } });
  expect(partial.status).toBe(206);
  expect(Buffer.from(await partial.arrayBuffer())).toEqual(original.subarray(0, 4));
  const contentHead = await fetch(`${url}?inline=1`, { method: "HEAD" });
  expect(contentHead.status).toBe(200);
  expect(await contentHead.text()).toBe("");
  expect(await readFile(thumbnailPath)).toEqual(bytes);
  const previews = [
    { href: url + "/thumbnail", etag: thumbnail.headers.get("etag")! },
    { href: url + "?inline=1", etag: content.headers.get("etag")! },
  ];
  expect(previews[0].etag).toMatch(/^W\//);
  expect(thumbnailHead.headers.get("etag")).toBe(previews[0].etag);
  expect(previews[1].etag).toBe(`"upload-${attachment.id}-original"`);
  expect(contentHead.headers.get("etag")).toBe(previews[1].etag);
  for (const { href, etag } of previews) {
    const conditional = await fetch(href, {
      headers: {
        "If-None-Match": `"other", ${etag.startsWith("W/") ? etag.slice(2) : `W/${etag}`}`,
      },
    });
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("etag")).toBe(etag);
    expect(conditional.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(await conditional.text()).toBe("");
  }
  for (const { href, etag, ifMatch, status } of [
    { ...previews[0], ifMatch: previews[0].etag, status: 412 },
    { ...previews[0], ifMatch: previews[0].etag.slice(2), status: 412 },
    { ...previews[0], ifMatch: "*", status: 304 },
    { ...previews[1], ifMatch: '"old"', status: 412 },
    { ...previews[1], ifMatch: `W/${previews[1].etag}`, status: 412 },
    { ...previews[1], ifMatch: previews[1].etag, status: 304 },
    { ...previews[1], ifMatch: "*", status: 304 },
  ]) {
    const response = await fetch(href, {
      headers: { "If-Match": ifMatch, "If-None-Match": etag },
    });
    expect(response.status, `${href} ${ifMatch}`).toBe(status);
    expect(await response.text(), `${href} ${ifMatch}`).toBe("");
  }

  const download = await fetch(url, { headers: { "If-None-Match": "*" } });
  expect(download.status).toBe(200);
  expect(download.headers.get("etag")).toBeNull();
  expect(download.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(original);

  await store.delete(attachment.sessionId, attachment.id);
  expect(await readdir(join(attachment.path, ".."))).toEqual([]);
  for (const { href, etag } of previews)
    expect((await fetch(href, { headers: { "If-None-Match": etag } })).status).toBe(404);
});

it("backfills legacy thumbnails once for concurrent requests and reuses them after restart", async () => {
  const sharp = (await import("sharp")).default;
  const { store, directory } = await storeFixture();
  const image = await sharp({ create: { width: 40, height: 20, channels: 3, background: "red" } })
    .png()
    .toBuffer();
  const attachment = await store.upload(
    "one-00000000000000000",
    "legacy.png",
    "application/octet-stream",
    (async function* () {
      yield image;
    })(),
  );
  const metadataPath = join(attachment.path, "..", attachment.id + ".meta.json");
  await fs.writeFile(metadataPath, JSON.stringify({ ...attachment, type: "image/png" }));
  const write = vi.spyOn(fs, "writeFile");
  const results = await Promise.all(
    Array.from({ length: 8 }, () => store.thumbnail(attachment.sessionId, attachment.id)),
  );
  const thumbnailPath = join(attachment.path, "..", attachment.id + ".thumb.webp");
  expect(results).toEqual(Array(8).fill(thumbnailPath));
  expect(await sharp(thumbnailPath).metadata()).toMatchObject({ width: 40, height: 20 });
  expect(
    write.mock.calls.filter(([path]) => String(path).endsWith(".thumb.webp.pending")),
  ).toHaveLength(1);
  write.mockClear();
  const restarted = new UploadStore(directory);
  await restarted.initialize();
  expect(await restarted.thumbnail(attachment.sessionId, attachment.id)).toBe(thumbnailPath);
  expect(write).not.toHaveBeenCalled();
});

it("keeps malformed image uploads successful and never substitutes originals for unavailable thumbnails", async () => {
  const { origin } = await fixture();
  const upload = await fetch(
    `${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=bad.png`,
    {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: "not an image",
    },
  );
  expect(upload.status).toBe(201);
  const attachment = (await upload.json()) as UploadAttachment;
  const url = `${origin}/uploads/${attachment.sessionId}/${attachment.id}`;
  expect((await fetch(url + "/thumbnail")).status).toBe(404);
  expect(await (await fetch(`${url}?inline=1`)).text()).toBe("not an image");
  expect(
    (await fetch(url.replace(attachment.sessionId, "two-00000000000000000") + "/thumbnail")).status,
  ).toBe(404);
});

it("does not delay upload completion and waits for thumbnail writes before finishing deletion", async () => {
  const sharp = (await import("sharp")).default;
  const { store } = await storeFixture();
  const image = await sharp({ create: { width: 20, height: 10, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith(".thumb.webp")) {
      started();
      await blocked;
    }
    return rename(from, to);
  });
  try {
    const attachment = await store.upload(
      "one-00000000000000000",
      "image.png",
      "image/png",
      (async function* () {
        yield image;
      })(),
    );
    await writing;
    const deletion = store.delete(attachment.sessionId, attachment.id);
    await vi.waitFor(async () =>
      expect(await store.get(attachment.sessionId, attachment.id)).toBeNull(),
    );
    expect(await store.thumbnail(attachment.sessionId, attachment.id)).toBeNull();
    release();
    await deletion;
    expect(await readdir(join(attachment.path, ".."))).toEqual([]);
  } finally {
    release();
  }
});

it("skips BMP thumbnail generation while preserving inline originals and downloads", async () => {
  const { store, origin } = await fixture();
  const thumbnail = vi.spyOn(store, "thumbnail");
  const bmp = Buffer.alloc(58);
  bmp.write("BM");
  bmp.writeUInt32LE(58, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18);
  bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp[56] = 255;
  const response = await fetch(
    `${origin}/api/v1/sessions/one-00000000000000000/uploads?filename=photo.bmp`,
    {
      method: "POST",
      headers: { "Content-Type": "image/bmp" },
      body: new Uint8Array(bmp),
    },
  );
  expect(response.status).toBe(201);
  const attachment = (await response.json()) as UploadAttachment;
  expect(thumbnail).not.toHaveBeenCalled();
  const url = `${origin}/uploads/${attachment.sessionId}/${attachment.id}`;
  const content = await fetch(`${url}?inline=1`);
  expect(content.headers.get("content-type")).toBe("image/bmp");
  expect(content.headers.get("cache-control")).toBe("private, max-age=86400");
  expect(Buffer.from(await content.arrayBuffer())).toEqual(bmp);
  expect((await fetch(url + "/thumbnail")).status).toBe(404);
  const download = await fetch(url);
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(download.headers.get("content-disposition")).toMatch(/^attachment;/);
  expect(download.headers.get("cache-control")).toBe("private, no-store");
  expect(await readdir(join(attachment.path, ".."))).toHaveLength(2);
});

it("remuxes only built-in recordings and keeps the original on parse failure", async () => {
  const { origin } = await fixture();
  const { bytes } = await recordingSample(new WebMOutputFormat());
  const upload = async (body: Uint8Array<ArrayBuffer>, recording: boolean) => {
    const response = await fetch(
      origin + uploadApiPath + "?filename=recording.weba" + (recording ? "&source=recording" : ""),
      {
        method: "POST",
        headers: { "Content-Type": "audio/webm" },
        body,
      },
    );
    expect(response.status).toBe(201);
    const attachment = (await response.json()) as UploadAttachment;
    const stored = await readFile(attachment.path);
    expect(attachment.size).toBe(stored.length);
    return { attachment, stored };
  };
  const plain = await upload(bytes, false);
  expect(plain.stored).toEqual(Buffer.from(bytes));
  expect(plain.attachment.filename).toBe("recording.weba");
  const clip = await upload(bytes, true);
  expect(clip.attachment).toMatchObject({
    type: "audio/ogg",
    filename: "recording.ogg",
    path: expect.stringMatching(/\.ogg$/),
  });
  expect(clip.stored.toString("ascii", 0, 4)).toBe("OggS");
  const invalid = bytes.slice(0, 3);
  const fallback = await upload(invalid, true);
  expect(fallback.attachment).toMatchObject({ type: "audio/webm", filename: "recording.weba" });
  expect(fallback.stored).toEqual(Buffer.from(invalid));
});

it("streams allowed audio inline with byte ranges and preserves downloads", async () => {
  const { origin } = await fixture();
  for (const type of [
    "audio/webm",
    "audio/webm; codecs=opus",
    "audio/mp4",
    "audio/x-m4a",
    "audio/ogg",
    "audio/html",
  ]) {
    const filename = type === "audio/html" ? "clip.html" : "clip.webm";
    const result = await fetch(
      origin + `/api/v1/sessions/one-00000000000000000/uploads?filename=${filename}`,
      { method: "POST", headers: { "Content-Type": type }, body: "abcdefgh" },
    );
    const { sessionId, id } = (await result.json()) as UploadAttachment;
    const url = origin + "/uploads/" + sessionId + "/" + id;
    const inline = url + "?inline=1";
    const response = await fetch(inline, { headers: { Range: "bytes=1-3" } });
    if (type === "audio/html") {
      expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
      continue;
    }
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe(type.split(";", 1)[0]!.trim().toLowerCase());
    expect(response.headers.get("content-range")).toBe("bytes 1-3/8");
    expect(await response.text()).toBe("bcd");
    const invalid = await fetch(inline, { headers: { Range: "bytes=8-" } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe("bytes */8");
    expect(invalid.headers.get("cache-control")).toBe("private, no-store");
    expect(invalid.headers.get("etag")).toBeNull();
    expect((await fetch(url)).headers.get("content-disposition")).toMatch(/^attachment;/);
  }
});

it("serves unified file previews for uploaded markdown, pdf, video, and binary attachments", async () => {
  const { origin } = await fixture();
  const baseApi = `${origin}${uploadApiPath}`;
  const upload = async (filename: string, contentType: string, body: BodyInit) =>
    (await (
      await fetch(`${baseApi}?filename=${encodeURIComponent(filename)}`, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body,
      })
    ).json()) as UploadAttachment;

  const missing = await fetch(`${baseApi}/00000000-0000-4000-8000-000000000099`);
  expect(missing.status).toBe(404);

  const mdUpload = await upload("notes.md", "text/markdown", "# Title\n\nHello");
  const mdPreview = await fetch(`${baseApi}/${mdUpload.id}`);
  expect(mdPreview.status).toBe(200);
  expect(await mdPreview.json()).toMatchObject({
    id: mdUpload.id,
    filename: "notes.md",
    title: "notes.md",
    preview: "markdown",
    content: "# Title\n\nHello",
    url: `/uploads/${uploadSessionId}/${mdUpload.id}/view`,
    downloadUrl: `/uploads/${uploadSessionId}/${mdUpload.id}`,
  });

  const pdfUpload = await upload("manual.pdf", "application/pdf", "%PDF-1.4\n");
  expect(await (await fetch(`${baseApi}/${pdfUpload.id}`)).json()).toMatchObject({
    preview: "pdf",
    content: null,
  });
  const pdfInline = await fetch(`${origin}/uploads/${uploadSessionId}/${pdfUpload.id}?inline=1`);
  expect(pdfInline.status).toBe(200);
  expect(pdfInline.headers.get("content-type")).toBe("application/pdf");
  expect(pdfInline.headers.get("content-disposition")).toMatch(/^inline;/);
  expect(pdfInline.headers.get("content-security-policy")).toBeNull();

  const videoUpload = await upload("demo.mp4", "video/mp4", "0123456789");
  expect(await (await fetch(`${baseApi}/${videoUpload.id}`)).json()).toMatchObject({
    preview: "video",
    content: null,
  });
  const videoRange = await fetch(
    `${origin}/uploads/${uploadSessionId}/${videoUpload.id}?inline=1`,
    { headers: { Range: "bytes=2-5" } },
  );
  expect(videoRange.status).toBe(206);
  expect(videoRange.headers.get("content-type")).toBe("video/mp4");
  expect(videoRange.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(await videoRange.text()).toBe("2345");

  const audioWebm = await upload("clip.webm", "audio/webm; codecs=opus", "audio-data");
  expect(await (await fetch(`${baseApi}/${audioWebm.id}`)).json()).toMatchObject({
    preview: "audio",
    content: null,
  });

  for (const [filename, contentType, body, expectedType] of [
    ["photo.bmp", "image/bmp", "BM", "image/bmp"],
    ["photo", "IMAGE/PNG; charset=binary", "png-bytes", "image/png"],
  ] as const) {
    const imageUpload = await upload(filename, contentType, body);
    expect(await (await fetch(`${baseApi}/${imageUpload.id}`)).json(), filename).toMatchObject({
      preview: "image",
      content: null,
    });
    const inline = await fetch(`${origin}/uploads/${uploadSessionId}/${imageUpload.id}?inline=1`);
    expect(inline.status, filename).toBe(200);
    expect(inline.headers.get("content-type"), filename).toBe(expectedType);
    expect(inline.headers.get("content-disposition"), filename).toMatch(/^inline;/);
  }

  for (const [filename, body] of [
    ["archive.zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])],
    ["nul.txt", Buffer.from([0x61, 0x00, 0x62])],
    ["bad-utf8.md", Buffer.from([0xff, 0xfe, 0xfd])],
    ["oversize.txt", Buffer.alloc(MAX_PREVIEW_BYTES + 1, 0x61)],
  ] as const) {
    const uploaded = await upload(filename, "application/octet-stream", body);
    expect(await (await fetch(`${baseApi}/${uploaded.id}`)).json(), filename).toMatchObject({
      preview: null,
      content: null,
    });
  }
});
