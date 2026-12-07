import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  CatalogCapacityError,
  SessionCatalogService,
} from "../../src/server/catalog/session-catalog-service.js";
import { createApiRouter } from "../../src/server/http/api-router.js";
import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import { startHttpServer } from "../helpers/http-server.js";
import { createCodexSessionReadService } from "./codex-read-helper.js";

async function startApi() {
  const repository = await createCodexSessionReadService(resolve("tests/fixtures/codex-home"));

  const updates = new SessionUpdatesService(repository, {
    probeIntervalMs: 5,
    waitTimeoutMs: 15,
  });
  const catalog = new SessionCatalogService(repository);
  const { base } = await startHttpServer(
    createApiRouter({ sessions: repository, catalog, updates }),
    () => {
      catalog.close();
      updates.close();
    },
  );
  return { base, repository };
}

const REVISION = "a".repeat(43);

describe("catalog HTTP", () => {
  it("validates catalog queries and includes watched session details", async () => {
    const { base, repository } = await startApi();
    const list = await repository.list();
    const id = list.sessions.find((session) => session.title === "Synthetic trace")!.id;
    const detail = await repository.getSession(id);
    expect(detail).not.toBeNull();
    const root = `${base}/api/v1/sessions`;
    for (const query of [
      `after=${REVISION}`,
      "wait=1",
      "wait=true",
      `revision=${REVISION}`,
      `wait=false&revision=${REVISION}`,
      "wait=true&revision=invalid",
      `wait=true&revision=${REVISION}&extra=1`,
      "sessionId=bad",
      `sessionRevision=${REVISION}`,
      `sessionId=${id}&sessionRevision=${REVISION}`,
      `wait=true&revision=${REVISION}&sessionRevision=${REVISION}`,
      `wait=true&revision=${REVISION}&sessionId=${id}&sessionRevision=malformed`,
      `wait=false&sessionId=${id}&sessionRevision=${REVISION}`,
    ]) {
      const invalid = await fetch(`${base}/api/v1/sessions?${query}`);
      expect(invalid.status, query).toBe(400);
      expect(await invalid.json(), query).toMatchObject({ error: { code: "invalid_query" } });
    }
    expect((await fetch(`${root}?wait=true`, { method: "HEAD" })).status).toBe(400);

    const plain = await fetch(`${root}?sessionId=${id}`);
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({ ...list, sessionDetail: detail });

    const watch = `${root}?wait=true&revision=${list.revision}`;
    const withSession = await fetch(`${watch}&sessionId=${id}`);
    expect(withSession.status).toBe(200);
    expect(await withSession.json()).toEqual({ sessionDetail: detail });

    const missing = await fetch(`${watch}&sessionId=session_missing_123456789`);
    expect(missing.status).toBe(200);
    expect(await missing.json()).toEqual({ sessionDetail: null });
  });

  it("bypasses wait capacity for plain and HEAD reads and cleans up disconnects", async () => {
    const { base } = await startApi();
    const wait = vi
      .spyOn(SessionCatalogService.prototype, "wait")
      .mockRejectedValueOnce(new CatalogCapacityError("Retry shortly"));
    const waitUrl = `${base}/api/v1/sessions?wait=true&revision=${REVISION}`;
    const full = await fetch(waitUrl);
    expect(full.status).toBe(429);
    expect(full.headers.get("retry-after")).toBe("2");
    expect(await full.json()).toMatchObject({ error: { code: "catalog_capacity_exceeded" } });

    for (const query of ["", "?wait=false"]) {
      expect((await fetch(`${base}/api/v1/sessions${query}`)).status, query).toBe(200);
    }
    expect((await fetch(waitUrl, { method: "HEAD" })).status).toBe(200);
    expect(wait).toHaveBeenCalledTimes(1);

    let connected!: () => void;
    const connection = new Promise<void>((resolve) => {
      connected = resolve;
    });
    let disconnected!: () => void;
    const disconnection = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    wait.mockImplementationOnce(
      async (_revision, signal) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener(
            "abort",
            () => {
              disconnected();
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
          connected();
        }),
    );
    const controller = new AbortController();
    const pending = fetch(waitUrl, { signal: controller.signal });
    const aborted = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await connection;
    controller.abort();
    await aborted;
    await disconnection;
  });
});
