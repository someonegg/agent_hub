import { resolve } from "node:path";

import { expect, it, vi } from "vitest";

import { SessionCatalogService } from "../../src/server/catalog/session-catalog-service.js";
import { createApiRouter } from "../../src/server/http/api-router.js";
import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import { startHttpServer } from "../helpers/http-server.js";
import { createCodexSessionReadService } from "./codex-read-helper.js";

it("serves messages from the reader snapshot, with validated pagination and missing-session errors", async () => {
  const sessions = await createCodexSessionReadService(resolve("tests/fixtures/codex-home"));
  const catalog = new SessionCatalogService(sessions);
  const updates = new SessionUpdatesService(sessions);
  const { base } = await startHttpServer(createApiRouter({ sessions, catalog, updates }), () => {
    catalog.close();
    updates.close();
  });
  const session = (await sessions.list()).sessions.find(
    (item) => item.title === "Synthetic trace",
  )!;
  const root = `${base}/api/v1/sessions/${session.id}/messages`;
  const response = await fetch(`${root}?after=0&limit=1`);
  expect(response.status).toBe(200);
  const first = await response.json();
  expect(first.items).toHaveLength(1);
  expect(
    first.items.every((item: { kind: string }) => ["message", "user_input"].includes(item.kind)),
  ).toBe(true);
  expect(first.session.status).toBe("normal");
  expect(first.interaction).toEqual({ supported: false, attachCommand: null });
  expect(first).not.toHaveProperty("interactionSession");
  expect(first.stateRevision).toMatch(/^[\w-]{43}$/);
  const tail = await (await fetch(`${root}?after=${first.items.at(-1)!.ordinal}`)).json();
  expect(
    tail.items.every((item: { ordinal: number }) => item.ordinal > first.items.at(-1)!.ordinal),
  ).toBe(true);
  const metadata = await (await fetch(root.replace(/\/messages$/, ""))).json();
  const { items, ...pageMetadata } = first;
  expect(metadata).toEqual(pageMetadata);
  const previous = await (await fetch(`${root}?before=2&limit=1`)).json();
  expect(previous.items).toEqual(items);
  expect(previous.total).toBe(first.total);

  for (const query of [`after=${first.total + 1}`, `before=${first.total + 2}`]) {
    const invalid = await fetch(`${root}?${query}`);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "ordinal_out_of_range" } });
  }
  for (const query of [
    "limit=0",
    "after=-1",
    "after=0&after=1",
    "before=9007199254740992",
    "after=0&before=1",
    "before=1&wait=true",
  ]) {
    const invalid = await fetch(`${root}?${query}`);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "invalid_query" } });
    expect((await fetch(`${root}?${query}`, { method: "HEAD" })).status).toBe(400);
  }
  expect((await fetch(`${base}/api/v1/sessions/${"a".repeat(43)}/messages`)).status).toBe(404);
});

it("long-polls messages with baseline, timeout and disconnect cleanup", async () => {
  const sessions = await createCodexSessionReadService(resolve("tests/fixtures/codex-home"));
  const catalog = new SessionCatalogService(sessions);
  const updates = new SessionUpdatesService(sessions, {
    waitTimeoutMs: 30,
    probeIntervalMs: 5,
    maxWaitersPerSession: 1,
  });
  const { base } = await startHttpServer(createApiRouter({ sessions, catalog, updates }), () => {
    catalog.close();
    updates.close();
  });
  const id = (await sessions.list()).sessions[0]!.id;
  const root = `${base}/api/v1/sessions/${id}/messages`;
  const page = await (await fetch(`${root}?after=0&limit=300`)).json();
  const query = `after=${page.total}&wait=true`;
  const baseline = await (await fetch(`${root}?${query}`)).json();
  expect(baseline.items).toEqual([]);
  expect((await fetch(`${root}?${query}&stateRevision=${baseline.stateRevision}`)).status).toBe(
    204,
  );
  expect((await fetch(`${root}?wait=1`)).status).toBe(400);
  expect((await fetch(`${root}?stateRevision=invalid`)).status).toBe(400);
  const abort = new AbortController();
  const pending = fetch(`${root}?${query}&stateRevision=${baseline.stateRevision}`, {
    signal: abort.signal,
  });
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

it("serves plain and HEAD message reads even when long-poll capacity is full", async () => {
  const sessions = await createCodexSessionReadService(resolve("tests/fixtures/codex-home"));
  const catalog = new SessionCatalogService(sessions);
  const updates = new SessionUpdatesService(sessions, { maxWaiters: 1 });
  const { base } = await startHttpServer(createApiRouter({ sessions, catalog, updates }), () => {
    catalog.close();
    updates.close();
  });
  const id = (await sessions.list()).sessions[0]!.id;
  const page = (await sessions.messages(id, { after: 0, limit: 300 }))!;
  const abort = new AbortController();
  const pending = updates
    .wait(
      id,
      {
        after: page.total,
        wait: true,
        stateRevision: page.stateRevision,
      },
      abort.signal,
    )
    .catch((error: unknown) => error);
  const root = `${base}/api/v1/sessions/${id}/messages`;
  try {
    const read = vi.spyOn(sessions, "messages");
    expect((await fetch(`${root}?wait=true`)).status).toBe(429);
    for (const query of ["", "?wait=false", "?after=0&limit=1"]) {
      expect((await fetch(`${root}${query}`)).status).toBe(200);
    }
    expect((await fetch(`${root}?wait=true`, { method: "HEAD" })).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    abort.abort();
    await pending;
  }
});
