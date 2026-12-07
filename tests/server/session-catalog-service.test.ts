import { describe, expect, it, vi } from "vitest";

import {
  CATALOG_PROBE_INTERVAL_MS,
  CATALOG_WAIT_TIMEOUT_MS,
  MAX_CATALOG_WAITERS,
} from "../../src/server/catalog/config.js";
import {
  CatalogCapacityError,
  SessionCatalogService,
} from "../../src/server/catalog/session-catalog-service.js";
import type {
  SessionDetailResponse,
  SessionListResponse,
  UpdateRevision,
} from "../../src/shared/api-contract.js";

const initial: SessionListResponse = {
  agents: [],
  revision: "a".repeat(43),
  projects: [],
  sessions: [],
};

function makeDetail(
  id: string,
  revision: string,
  overrides: Partial<SessionDetailResponse> = {},
): SessionDetailResponse {
  return {
    session: {
      id,
      sourceId: id,
      title: `Session ${id}`,
      projectDirectory: "/work/demo",
      workingDirectory: "/work/demo",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      status: "live",
      resume: { allowed: false, reason: "already_live" },
      origin: {
        agent: "codex",
        runtimeName: "Codex",
        runtimeVersion: null,
        sourceType: "codex",
      },
      ...overrides.session,
    },
    interaction: overrides.interaction ?? {
      supported: true,
      state: "connected",
      activity: "idle",
      supersededBySessionId: null,
      attachCommand: null,
    },
    revision: revision as UpdateRevision,
    total: overrides.total ?? 3,
  };
}

function setup() {
  vi.useFakeTimers();
  let snapshot = initial;
  const details = new Map<string, SessionDetailResponse | null>();
  const sessions = {
    refresh: vi.fn(async () => {}),
    list: vi.fn(async () => snapshot),
    getSession: vi.fn(async (id: string) => details.get(id) ?? null),
  };
  const service = new SessionCatalogService(sessions);
  return {
    service,
    sessions,
    details,
    change: (rev = "b".repeat(43)) => {
      snapshot = { ...initial, revision: rev };
    },
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
describe("session catalog long polling", () => {
  it("returns a different revision immediately, without an idle timer", async () => {
    const { service } = setup();
    expect(await service.wait({ revision: "different" })).toEqual(initial);
    expect(vi.getTimerCount()).toBe(0);
    service.close();
  });
  it("shares probes, wakes all waiters on change, and stops when idle", async () => {
    const { service, sessions, change } = setup();
    const waits = Array.from({ length: 10 }, () => service.wait({ revision: initial.revision }));
    await flush();
    sessions.refresh.mockClear();
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS - 1);
    expect(sessions.refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sessions.refresh).toHaveBeenCalledTimes(1);
    change();
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);
    expect(
      (await Promise.all(waits)).every(
        (value) => value !== null && "revision" in value && value.revision === "b".repeat(43),
      ),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(CATALOG_WAIT_TIMEOUT_MS);
    expect(sessions.refresh).toHaveBeenCalledTimes(2);
    service.close();
  });
  it("times out at the configured boundary on updatedAt-only changes and carries updatedAt on the next snapshot", async () => {
    vi.useFakeTimers();
    let snapshot: SessionListResponse = {
      ...initial,
      sessions: [
        {
          agent: "default",
          id: "one",
          title: "One",
          projectDirectory: null,
          status: "normal",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
    };
    const sessions = {
      refresh: vi.fn(async () => {}),
      list: async () => snapshot,
      getSession: vi.fn(async () => null),
    };
    const service = new SessionCatalogService(sessions);
    const first = await sessions.list();
    const completed = vi.fn();
    const pending = service.wait({ revision: first.revision }).then(completed);
    await flush();
    snapshot = {
      ...snapshot,
      sessions: snapshot.sessions.map((session) => ({
        ...session,
        updatedAt: "2030-01-01T00:00:00Z",
      })),
    };
    await vi.advanceTimersByTimeAsync(CATALOG_WAIT_TIMEOUT_MS - 1);
    expect(completed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(completed).toHaveBeenCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
    const updated = await service.wait({ revision: "different" });
    expect(updated && "sessions" in updated ? updated.sessions[0]?.updatedAt : null).toBe(
      "2030-01-01T00:00:00Z",
    );
    service.close();
  });
  it("enforces capacity, frees disconnected slots, and releases every waiter on close", async () => {
    const { service } = setup();
    const controller = new AbortController();
    const first = service.wait({ revision: initial.revision }, controller.signal);
    const aborted = expect(first).rejects.toMatchObject({ name: "AbortError" });
    const waits = Array.from({ length: MAX_CATALOG_WAITERS - 1 }, () =>
      service.wait({ revision: initial.revision }),
    );
    await flush();
    await expect(service.wait({ revision: initial.revision })).rejects.toBeInstanceOf(
      CatalogCapacityError,
    );
    controller.abort();
    await aborted;
    const replacement = service.wait({ revision: initial.revision });
    await flush();
    service.close();
    expect(await replacement).toBeNull();
    expect(await Promise.all(waits)).toEqual(Array(MAX_CATALOG_WAITERS - 1).fill(null));
    expect(vi.getTimerCount()).toBe(0);
    await expect(service.wait({ revision: initial.revision })).rejects.toMatchObject({
      name: "AbortError",
    });
  });
  it("fails waiting requests cleanly when a shared probe fails", async () => {
    const { service, sessions } = setup();
    const pending = service.wait({ revision: initial.revision });
    const rejected = expect(pending).rejects.toThrow("source unavailable");
    await flush();
    sessions.refresh.mockRejectedValueOnce(new Error("source unavailable"));
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    service.close();
  });

  it("watches a session alongside the catalog, deduplicates session probes, and isolates per-session errors", async () => {
    const { service, sessions, details, change } = setup();
    const idA = "session_aaaaaaaaaaaaaaaaaaaa";
    const idB = "session_bbbbbbbbbbbbbbbbbbbb";
    const rev1 = "1".repeat(43) as UpdateRevision;
    const rev2 = "2".repeat(43) as UpdateRevision;
    const detailA1 = makeDetail(idA, rev1);
    const detailA2 = makeDetail(idA, rev2, { total: 4 });
    const detailB1 = makeDetail(idB, rev1, {
      session: { ...detailA1.session, id: idB, status: "archived" },
    });
    details.set(idA, detailA1);
    details.set(idB, detailB1);

    // Plain read without/with sessionId
    expect(await service.read()).toEqual(initial);
    expect(await service.read(idA)).toEqual({ ...initial, sessionDetail: detailA1 });

    // wait=true with sessionId but omitted sessionRevision returns detail immediately
    expect(await service.wait({ revision: initial.revision, sessionId: idA })).toEqual({
      sessionDetail: detailA1,
    });

    // Multiple waiters watching same sessionId share one getSession per probe round
    sessions.getSession.mockClear();
    const watchersForA = [1, 2].map(() =>
      service.wait({ revision: initial.revision, sessionId: idA, sessionRevision: rev1 }),
    );
    const wB = service.wait({
      revision: initial.revision,
      sessionId: idB,
      sessionRevision: rev1,
    });
    const wList = service.wait({ revision: initial.revision });
    await flush();
    sessions.getSession.mockClear();

    // Only session A changes -> only A waiters wake with { sessionDetail }
    details.set(idA, detailA2);
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);
    expect(sessions.getSession).toHaveBeenCalledTimes(2); // once for A, once for B
    expect(await Promise.all(watchersForA)).toEqual([
      { sessionDetail: detailA2 },
      { sessionDetail: detailA2 },
    ]);

    // Per-session error on B fails only B waiter, leaving list waiter alive
    sessions.getSession.mockRejectedValueOnce(new Error("tmux failed"));
    const bRejected = expect(wB).rejects.toThrow("tmux failed");
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);
    await bRejected;

    // List change wakes list waiter and includes sessionDetail for watched sessions
    const wA3 = service.wait({
      revision: initial.revision,
      sessionId: idA,
      sessionRevision: rev2,
    });
    await flush();
    change("c".repeat(43));
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);
    expect(await wList).toEqual({ ...initial, revision: "c".repeat(43) });
    expect(await wA3).toEqual({
      ...initial,
      revision: "c".repeat(43),
      sessionDetail: detailA2,
    });

    // Missing/deleted session wakes with sessionDetail: null without 404
    details.delete(idA);
    expect(
      await service.wait({ revision: "c".repeat(43), sessionId: idA, sessionRevision: rev2 }),
    ).toEqual({ sessionDetail: null });

    // Archived session changes are reported normally
    const detailB2 = makeDetail(idB, rev2, {
      session: { ...detailB1.session, status: "normal" },
    });
    const wArchived = service.wait({
      revision: "c".repeat(43),
      sessionId: idB,
      sessionRevision: rev1,
    });
    await flush();
    details.set(idB, detailB2);
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);
    expect(await wArchived).toEqual({ sessionDetail: detailB2 });

    service.close();
  });

  it("does not report sessionDetail: null for a waiter joining mid-probe", async () => {
    const { service, sessions, details } = setup();
    const idA = "session_aaaaaaaaaaaaaaaaaaaa";
    const idB = "session_bbbbbbbbbbbbbbbbbbbb";
    const rev1 = "1".repeat(43) as UpdateRevision;
    const rev2 = "2".repeat(43) as UpdateRevision;
    details.set(idA, makeDetail(idA, rev1));
    details.set(idB, makeDetail(idB, rev1));

    const wA = service.wait({
      revision: initial.revision,
      sessionId: idA,
      sessionRevision: rev1,
    });
    await flush();

    let resolveA!: (value: SessionDetailResponse | null) => void;
    sessions.getSession.mockImplementationOnce(
      () =>
        new Promise<SessionDetailResponse | null>((done) => {
          resolveA = done;
        }),
    );

    // Start probe round for A
    await vi.advanceTimersByTimeAsync(CATALOG_PROBE_INTERVAL_MS);

    // While A's probe is in-flight, B joins with matching revision
    let bResolved: unknown = "pending";
    const wB = service
      .wait({ revision: initial.revision, sessionId: idB, sessionRevision: rev1 })
      .then((value) => {
        bResolved = value;
        return value;
      });
    await flush();

    // Finish A's probe -> A resolves, B must NOT falsely resolve with null
    resolveA(makeDetail(idA, rev2));
    expect(await wA).toEqual({ sessionDetail: makeDetail(idA, rev2) });
    await flush();
    expect(bResolved).toBe("pending");

    service.close();
    expect(await wB).toBeNull();
  });
});

it("counts unresolved initial reads and releases slots on cancellation and close", async () => {
  vi.useFakeTimers();
  let resolve!: (value: SessionListResponse) => void;
  const sessions = {
    refresh: vi.fn(),
    list: vi.fn(
      () =>
        new Promise<SessionListResponse>((done) => {
          resolve = done;
        }),
    ),
    getSession: vi.fn(async () => null),
  };
  const service = new SessionCatalogService(sessions);
  const abort = new AbortController();
  const first = service.wait({ revision: initial.revision }, abort.signal);
  const canceled = expect(first).rejects.toMatchObject({ name: "AbortError" });
  const others = Array.from({ length: MAX_CATALOG_WAITERS - 1 }, () =>
    service.wait({ revision: initial.revision }),
  );
  await expect(service.wait({ revision: initial.revision })).rejects.toBeInstanceOf(
    CatalogCapacityError,
  );
  const reads = [service.read(), service.read()];
  expect(sessions.list).toHaveBeenCalledTimes(1);
  abort.abort();
  await canceled;
  const replacement = service.wait({ revision: initial.revision });
  service.close();
  expect(await replacement).toBeNull();
  expect(await Promise.all(others)).toEqual(Array(MAX_CATALOG_WAITERS - 1).fill(null));
  resolve(initial);
  expect(await Promise.all(reads)).toEqual([initial, initial]);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});
