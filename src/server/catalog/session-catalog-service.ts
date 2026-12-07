import type {
  SessionDetailResponse,
  SessionListResponse,
  SessionWatchResponse,
  UpdateRevision,
} from "../../shared/api-contract.js";
import type { SessionReader } from "../application/session-reader.js";
import {
  CATALOG_PROBE_INTERVAL_MS,
  CATALOG_WAIT_TIMEOUT_MS,
  MAX_CATALOG_WAITERS,
} from "./config.js";

export class CatalogCapacityError extends Error {}

export interface SessionCatalogWaitQuery {
  readonly revision: string;
  readonly sessionId?: string;
  readonly sessionRevision?: UpdateRevision;
}

interface Waiter extends SessionCatalogWaitQuery {
  finish: (value: SessionWatchResponse | null) => void;
  fail: (reason: unknown) => void;
}

/** One probe loop for every waiting directory request. No loop when idle. */
export class SessionCatalogService {
  #waiters = new Set<Waiter>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #probe: Promise<SessionListResponse> | null = null;
  #sessionProbes = new Map<string, Promise<SessionDetailResponse | null>>();
  #closed = false;
  #probing = false;
  constructor(private readonly sessions: Pick<SessionReader, "refresh" | "list" | "getSession">) {}

  async read(sessionId?: string): Promise<SessionListResponse> {
    if (sessionId === undefined) return this.#read();
    const [list, sessionDetail] = await Promise.all([this.#read(), this.#readSession(sessionId)]);
    return { ...list, sessionDetail };
  }

  async wait(
    query: SessionCatalogWaitQuery,
    signal?: AbortSignal,
  ): Promise<SessionWatchResponse | null> {
    this.#assertOpen(signal);
    if (this.#waiters.size >= MAX_CATALOG_WAITERS)
      throw new CatalogCapacityError("Too many catalog requests are waiting; retry shortly");
    return new Promise<SessionWatchResponse | null>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        settled = true;
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        this.#waiters.delete(waiter);
        if (this.#waiters.size === 0) {
          clearTimeout(this.#timer);
          this.#timer = undefined;
        }
      };
      const waiter: Waiter = {
        ...query,
        finish: (result) => {
          if (!settled) {
            cleanup();
            resolve(result);
          }
        },
        fail: (reason) => {
          if (!settled) {
            cleanup();
            reject(reason);
          }
        },
      };
      const abort = () => waiter.fail(new DOMException("Aborted", "AbortError"));
      const timeout = setTimeout(() => waiter.finish(null), CATALOG_WAIT_TIMEOUT_MS);
      this.#waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      const initial = Promise.all([
        this.#read(),
        query.sessionId === undefined ? undefined : this.#readSession(query.sessionId),
      ]);
      void initial.then(([list, detail]) => {
        if (settled) return;
        if (!this.#evaluate(waiter, list, detail)) this.#schedule();
      }, waiter.fail);
    });
  }

  #assertOpen(signal?: AbortSignal) {
    if (this.#closed || signal?.aborted) throw new DOMException("Aborted", "AbortError");
  }

  #evaluate(
    waiter: Waiter,
    snapshot: SessionListResponse,
    detail: SessionDetailResponse | null | undefined,
  ): boolean {
    const listChanged = snapshot.revision !== waiter.revision;
    if (listChanged) {
      waiter.finish(detail === undefined ? snapshot : { ...snapshot, sessionDetail: detail });
      return true;
    }
    if (detail === null || (detail !== undefined && detail.revision !== waiter.sessionRevision)) {
      waiter.finish({ sessionDetail: detail });
      return true;
    }
    return false;
  }

  #read(refresh = false) {
    if (this.#probe !== null) return this.#probe;
    this.#probe = (async () => {
      if (refresh) await this.sessions.refresh();
      return this.sessions.list();
    })();
    const probe = this.#probe;
    const clear = () => {
      if (this.#probe === probe) this.#probe = null;
    };
    void probe.then(clear, clear);
    return probe;
  }

  #readSession(sessionId: string, fresh = false): Promise<SessionDetailResponse | null> {
    if (!fresh) {
      const existing = this.#sessionProbes.get(sessionId);
      if (existing !== undefined) return existing;
    }
    const probe = (async () => this.sessions.getSession(sessionId))();
    this.#sessionProbes.set(sessionId, probe);
    const clear = () => {
      if (this.#sessionProbes.get(sessionId) === probe) this.#sessionProbes.delete(sessionId);
    };
    void probe.then(clear, clear);
    return probe;
  }

  #schedule() {
    if (this.#closed || this.#probing || this.#timer !== undefined || this.#waiters.size === 0)
      return;
    this.#timer = setTimeout(async () => {
      this.#timer = undefined;
      this.#probing = true;
      try {
        const snapshot = await this.#read(true);
        const waiters = [...this.#waiters];
        const sessionIds = new Set<string>();
        for (const waiter of waiters) {
          if (waiter.sessionId !== undefined) sessionIds.add(waiter.sessionId);
        }
        const detailResults = new Map<string, PromiseSettledResult<SessionDetailResponse | null>>();
        if (sessionIds.size > 0) {
          const ids = [...sessionIds];
          const settled = await Promise.allSettled(ids.map((id) => this.#readSession(id, true)));
          for (let i = 0; i < ids.length; i++) {
            detailResults.set(ids[i]!, settled[i]!);
          }
        }
        for (const waiter of waiters) {
          if (!this.#waiters.has(waiter)) continue;
          const result =
            waiter.sessionId === undefined ? undefined : detailResults.get(waiter.sessionId);
          if (result?.status === "rejected") {
            waiter.fail(result.reason);
            continue;
          }
          this.#evaluate(waiter, snapshot, result?.value);
        }
      } catch (reason) {
        for (const waiter of this.#waiters) waiter.fail(reason);
      } finally {
        this.#probing = false;
        this.#schedule();
      }
    }, CATALOG_PROBE_INTERVAL_MS);
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const waiter of this.#waiters) waiter.finish(null);
  }
}
