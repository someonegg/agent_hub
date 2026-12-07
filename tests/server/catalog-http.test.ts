import { describe, expect, it, vi } from "vitest";

import {
  CatalogCapacityError,
  SessionCatalogService,
} from "../../src/server/catalog/session-catalog-service.js";
import { createApiRouter } from "../../src/server/http/api-router.js";
import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import { startHttpServer } from "../helpers/http-server.js";
import { createTempDirectory } from "../helpers/temp-directories.js";
import { createCodexSessionReadService } from "./codex-read-helper.js";

async function startApi() {
  const agent = await createTempDirectory("catalog-http-");
  const repository = await createCodexSessionReadService(agent);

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
  return { base };
}

const REVISION = "a".repeat(43);

describe("catalog HTTP capacity", () => {
  it("validates catalog query parameters, bypasses wait capacity for plain/HEAD reads, and cleans up disconnects", async () => {
    const { base } = await startApi();
    for (const query of [
      `after=${REVISION}`,
      "wait=1",
      "wait=true",
      `revision=${REVISION}`,
      `wait=false&revision=${REVISION}`,
      "wait=true&revision=invalid",
      `wait=true&revision=${REVISION}&extra=1`,
    ]) {
      const invalid = await fetch(`${base}/api/v1/sessions?${query}`);
      expect(invalid.status, query).toBe(400);
      expect(await invalid.json(), query).toMatchObject({ error: { code: "invalid_query" } });
      expect(
        (await fetch(`${base}/api/v1/sessions?${query}`, { method: "HEAD" })).status,
        query,
      ).toBe(400);
    }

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
