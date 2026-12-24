import { afterEach, expect, it, vi } from "vitest";

import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import type { UpdateRevision } from "../../src/shared/api-contract.js";
import type { MessageItem } from "../../src/shared/domain.js";
import { sessionDetail } from "../helpers/session-fixtures.js";

const controllers: SessionUpdatesService[] = [];
afterEach(() => {
  controllers.forEach((service) => service.close());
  controllers.length = 0;
});
function fixture() {
  vi.useFakeTimers();
  let title = "Session";
  let items: MessageItem[] = [];
  const service = new SessionUpdatesService(
    {
      readMessages: async () => {
        const state = {
          session: sessionDetail({ title }),
          interaction: { supported: false as const, attachCommand: null },
          revision: title as never,
          total: items.length,
        };
        return {
          state,
          page: (query: { after?: number }) => ({
            ...state,
            items: items.filter((item) => item.ordinal > (query.after ?? 0)),
          }),
        };
      },
    },
    { probeIntervalMs: 10, waitTimeoutMs: 50, maxWaiters: 2, maxWaitersPerSession: 1 },
  );
  controllers.push(service);
  return {
    service,
    change: () => {
      title = "Changed";
    },
    append: () => {
      items = [
        {
          kind: "message",
          id: "m",
          ordinal: 7,
          timestamp: null,
          role: "user",
          phase: null,
          itemType: null,
          markdown: "Hello",
        },
      ];
    },
  };
}
const INITIAL_REVISION = "Session" as UpdateRevision;
const DIFFERENT_REVISION = "Different" as UpdateRevision;

it("returns different revisions and backlog immediately", async () => {
  const f = fixture();
  const baseline = await f.service.wait("s", {
    after: 0,
    wait: true,
    revision: DIFFERENT_REVISION,
  });
  expect(baseline?.revision).toBe(INITIAL_REVISION);
  f.append();
  const result = await f.service.wait("s", {
    after: 0,
    wait: true,
    revision: INITIAL_REVISION,
  });
  expect(result?.items[0]?.ordinal).toBe(7);
});
it("wakes for message and state changes from one observation", async () => {
  for (const kind of ["message", "state"] as const) {
    const f = fixture();
    const pending = f.service.wait("s", {
      after: 0,
      wait: true,
      revision: INITIAL_REVISION,
    });
    await vi.advanceTimersByTimeAsync(0);
    if (kind === "message") f.append();
    else f.change();
    await vi.advanceTimersByTimeAsync(10);
    const result = await pending;
    expect(kind === "message" ? result?.items.length : result?.session.title, kind).toBe(
      kind === "message" ? 1 : "Changed",
    );
    f.service.close();
  }
});
it("times out, limits waiting capacity, and releases it on cancellation", async () => {
  const f = fixture();
  const query = { after: 0, wait: true as const, revision: INITIAL_REVISION };
  const abort = new AbortController();
  const pending = f.service.wait("s", query, abort.signal);
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(f.service.wait("s", query)).rejects.toMatchObject({
    code: "updates_capacity_exceeded",
  });
  abort.abort();
  await rejected;
  const timeout = f.service.wait("s", query);
  await vi.advanceTimersByTimeAsync(50);
  expect(await timeout).toBeNull();
});
