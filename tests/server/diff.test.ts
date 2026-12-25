import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { DiffStore } from "../../src/server/hosting/diff-store.js";
import { createServer, listenServer } from "../../src/server/http/create-server.js";
import { parseDiff } from "../../src/shared/diff.js";
import { cleanupAfterEach } from "../helpers/cleanup.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

async function fixture() {
  const root = await createTempDirectory("hub-diffs-");
  const source = join(root, "test.diff");
  await writeFile(
    source,
    "diff --git a/test b/test\n--- a/test\n+++ b/test\n@@ -1 +1 @@\n-before\n+<script>after</script>\n\\ No newline at end of file\n",
  );
  return { root, source, store: new DiffStore(join(root, "hosting")) };
}
it("publishes independent snapshots offline and serializes concurrent writes and idempotent deletion", async () => {
  const { root, source, store } = await fixture();
  await expect(store.publish(root)).rejects.toThrow("Diff source must be a regular file");
  const entries = await Promise.all(
    Array.from({ length: 3 }, () => store.publish(source, "Review")),
  );
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(3);
  await writeFile(source, "changed");
  expect((await store.get(entries[0].id))?.raw).toContain("<script>");
  await Promise.all(entries.map((entry) => store.delete(entry.id)));
  await store.delete(entries[0].id);
  expect(await store.list()).toEqual([]);
  expect(await readFile(source, "utf8")).toBe("changed");
  expect(await store.get("../../test")).toBeNull();
  await expect(store.delete("../test")).rejects.toThrow(/UUID/);
});
it("lists valid metadata without opening bodies and skips damaged entries", async () => {
  const { root, source, store } = await fixture();
  const valid = await store.publish(source, "Valid");
  const damaged = await store.publish(source, "Damaged");
  const damagedDirectory = join(root, "hosting", "diffs", damaged.id);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await store.get(valid.id)).toMatchObject(valid);

  const rawPath = join(root, "hosting", "diffs", valid.id, "raw.diff");
  // A directory makes body reads fail while leaving metadata readable.
  await rm(rawPath);
  await mkdir(rawPath);
  for (const metadata of ["{broken", "null", "{}"]) {
    await writeFile(join(damagedDirectory, "metadata.json"), metadata);
    warn.mockClear();
    expect(await store.list(), metadata).toEqual([valid]);
    expect(await store.get(damaged.id), metadata).toBeNull();
    expect(await store.exists(damaged.id), metadata).toBe(false);
    expect(warn, metadata).toHaveBeenCalledWith(
      expect.stringContaining(`Skipping damaged diff entry ${damagedDirectory}`),
    );
  }
});

it("parses hunks, counts, C-quoted UTF-8 paths, spaces, and no-newline markers", () => {
  const parsed = parseDiff(
    'diff --git "a/\\344\\270\\255 file" "b/\\344\\270\\255 file"\n--- "a/\\344\\270\\255 file"\n+++ "b/\\344\\270\\255 file"\n@@ -2,2 +2,3 @@\n keep\n-old\n+new\n+extra\n\\ No newline at end of file\n@@ -8 +9 @@\n-x\n+y\n',
  );
  expect(parsed.warning).toBe(false);
  expect(parsed.files[0]).toMatchObject({ path: "中 file", additions: 3, deletions: 2 });
  expect(parsed.files[0].lines.find((line) => line.text === "extra")).toMatchObject({
    next: 4,
  });
  expect(parsed.files[0].lines.at(-1)).toMatchObject({ text: "y", next: 9 });
});
it("supports added, deleted, renamed, mode-only and binary files, and warns on partial formats", () => {
  const parsed = parseDiff(`diff --git a/new file b/new file
new file mode 100644
--- /dev/null
+++ b/new file
@@ -0,0 +1 @@
+new
 diff invalid
`);
  expect(parsed.warning).toBe(true);
  expect(parsed.files[0]).toMatchObject({ path: "new file", additions: 1 });
  for (const body of [
    "deleted file mode 100644\n--- a/gone\n+++ /dev/null\n@@ -1 +0,0 @@\n-old",
    "similarity index 100%\nrename from gone\nrename to next",
    "old mode 100644\nnew mode 100755",
    "Binary files a/gone and b/next differ",
  ]) {
    expect(parseDiff(`diff --git a/gone b/gone\n${body}\n`).warning).toBe(false);
  }
  expect(parseDiff("garbage").warning).toBe(true);
  expect(parseDiff("diff --git a/x b/x\n@@ -1,2 +1 @@\n-a\n+b").warning).toBe(true);
});
it("gates routes, keeps CSP on the viewer, and returns 404 after deletion", async () => {
  const { root, source, store } = await fixture();
  const entry = await store.publish(source);
  const client = join(root, "client");
  await mkdir(client);
  await writeFile(join(client, "index.html"), "hub");
  for (const enabled of [false, true]) {
    const server = createServer({
      agents: [],
      host: "127.0.0.1",
      port: 0,
      clientDirectory: client,
      tls: { enabled: false },
      interactionEnabled: false,
      ...(enabled ? { hostingDirectory: join(root, "hosting") } : {}),
    });
    await listenServer(server, 0, "127.0.0.1");
    cleanupAfterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const origin = `http://127.0.0.1:${address.port}`;
    for (const path of [entry.url, `/api/v1/diffs/${entry.id}`]) {
      const response = await fetch(origin + path);
      expect(response.status).toBe(enabled ? 200 : 404);
      const policy = response.headers.get("content-security-policy");
      if (enabled && path === entry.url) {
        expect(policy).toContain("default-src 'self'");
        expect(policy).toContain("frame-ancestors 'none'");
      } else {
        expect(policy).toBeNull();
      }
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    if (enabled) {
      expect(
        (
          await fetch(origin + `/api/v1/diffs/${entry.id}`, {
            method: "DELETE",
            headers: { origin: "https://evil.example" },
          })
        ).status,
      ).toBe(403);
      expect((await fetch(origin + `/api/v1/diffs/${entry.id}`, { method: "DELETE" })).status).toBe(
        204,
      );
      expect(
        (
          await fetch(origin + `/api/v1/diffs/${entry.id}`, {
            method: "DELETE",
            headers: { origin: "https://evil.example" },
          })
        ).status,
      ).toBe(403);
      expect((await fetch(origin + entry.url)).status).toBe(200);
      for (const path of [`/api/v1/diffs/${entry.id}`, "/api/v1/diffs"])
        expect((await fetch(origin + path)).status).toBe(404);
    }
  }
});

it("removes Git's separator tab without trimming spaces in a filename", () => {
  const parsed = parseDiff(
    "diff --git a/a b  b/a b \n--- a/a b \t\n+++ b/a b \t\n@@ -1 +1 @@\n-a\n+b\n",
  );
  expect(parsed.files[0].path).toBe("a b ");
  expect(parsed.warning).toBe(false);
});

it("decodes mixed Git C escapes in file headers and patch paths", () => {
  const path = String.raw`name\a\b\f\v\n\t\r\\\"end`;
  const header = `diff --git "a/${path}" "b/${path}"\n`;
  const modeOnly = parseDiff(header + "old mode 100644\nnew mode 100755\n");
  const patch = parseDiff(header + `--- "a/${path}"\n+++ "b/${path}"\n@@ -1 +1 @@\n-old\n+new\n`);
  for (const parsed of [modeOnly, patch]) {
    expect(parsed.warning).toBe(false);
    expect(parsed.files[0].path).toBe('name\u0007\b\f\u000b\n\t\r\\"end');
  }
});

it("resolves repeated, renamed/copied, and quoted diff header paths", () => {
  for (const path of ["foo b/bar b/baz", " leading b/trailing "]) {
    for (const body of [
      "old mode 100644\nnew mode 100755",
      "new file mode 100644",
      "deleted file mode 100644",
    ]) {
      const parsed = parseDiff(`diff --git a/${path} b/${path}\n${body}\n`);
      expect(parsed.warning, `${path} / ${body}`).toBe(false);
      expect(parsed.files[0].path, `${path} / ${body}`).toBe(path);
    }
  }
  for (const operation of ["rename", "copy"]) {
    const parsed = parseDiff(`diff --git a/old b/name b/b/new b/name
similarity index 100%
${operation} from old b/name
${operation} to b/new b/name
`);
    expect(parsed.warning, operation).toBe(false);
    expect(parsed.files[0].path, operation).toBe("b/new b/name");
  }
  for (const header of ['"a/foo b/bar" b/foo b/bar', 'a/foo b/bar "b/foo b/bar"']) {
    const parsed = parseDiff(`diff --git ${header}\nold mode 100644\nnew mode 100755\n`);
    expect(parsed.warning, header).toBe(false);
    expect(parsed.files[0].path, header).toBe("foo b/bar");
  }
});

it("warns on unequal header paths unless subsequent headers resolve the name", () => {
  const header = "diff --git a/old b/path b/new b/path\n";
  expect(parseDiff(header + "old mode 100644\nnew mode 100755\n").warning).toBe(true);
  const parsed = parseDiff(
    header + "--- a/old b/path\n+++ b/new b/path\n@@ -1 +1 @@\n-old\n+new\n",
  );
  expect(parsed.warning).toBe(false);
  expect(parsed.files[0].path).toBe("new b/path");
});

it("serves pages and deletes resources without loading diff bodies", async () => {
  const { root, source, store } = await fixture();
  const entry = await store.publish(source);
  const readBody = vi
    .spyOn(DiffStore.prototype, "get")
    .mockRejectedValue(new Error("Unexpected body read"));
  const client = join(root, "client");
  await mkdir(client);
  await writeFile(join(client, "index.html"), "hub");
  const server = createServer({
    agents: [],
    host: "127.0.0.1",
    port: 0,
    clientDirectory: client,
    tls: { enabled: false },
    interactionEnabled: false,
    hostingDirectory: join(root, "hosting"),
  });
  await listenServer(server, 0, "127.0.0.1");
  cleanupAfterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const url = `http://127.0.0.1:${address.port}${entry.url}`;
  for (const method of ["GET", "HEAD"]) {
    const response = await fetch(url, { method });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(method === "GET" ? "hub" : "");
  }
  const removable = await store.publish(source);
  const deleteUrl = new URL(`/api/v1/diffs/${removable.id}`, url);
  const head = await fetch(deleteUrl, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect((await fetch(deleteUrl, { method: "DELETE" })).status).toBe(204);
  expect((await fetch(deleteUrl, { method: "HEAD" })).status).toBe(404);
  expect((await fetch(deleteUrl, { method: "DELETE" })).status).toBe(404);
  expect(readBody).not.toHaveBeenCalled();
  const raw = join(root, "hosting", "diffs", entry.id, "raw.diff");
  await rm(raw);
  expect((await fetch(new URL(`/api/v1/diffs/${entry.id}`, url), { method: "HEAD" })).status).toBe(
    404,
  );
  await mkdir(raw);
  expect(await store.exists(entry.id)).toBe(false);
  expect(await store.exists("../invalid")).toBe(false);
});
