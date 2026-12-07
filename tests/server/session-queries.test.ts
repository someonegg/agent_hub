import { expect, it, vi } from "vitest";

import {
  appendClaudeRecords,
  createClaudeState,
} from "../../src/server/adapters/claude/session-normalizer.js";
import type { DomainTimelineRecord } from "../../src/server/domain/session-domain.js";
import {
  MAX_ITEM_PAGE_BYTES,
  SessionQueries,
} from "../../src/server/repository/session-queries.js";

function message(index: number): Extract<DomainTimelineRecord, { kind: "message" }> {
  return {
    id: `item-${index}`,
    ordinal: index + 1,
    kind: "message",
    timestamp: null,
    role: "user",
    phase: null,
    itemType: null,
    markdown: "text",
  };
}
function countedTimeline(length: number, onRead: () => void): DomainTimelineRecord[] {
  return new Proxy(
    Array.from({ length }, (_, index) => message(index)),
    {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) onRead();
        return Reflect.get(target, property, receiver);
      },
    },
  );
}

it("reads empty timelines and continuous ordinals across first, middle, last and empty pages", () => {
  const queries = new SessionQueries();
  expect(queries.messages([], {})).toEqual([]);
  const timeline = Array.from({ length: 5 }, (_, index) => message(index));
  const first = queries.messages(timeline, { after: 0, limit: 2 });
  const middle = queries.messages(timeline, {
    limit: 2,
    after: first.at(-1)!.ordinal,
  });
  const last = queries.messages(timeline, {
    limit: 2,
    after: middle.at(-1)!.ordinal,
  });
  expect(first.map((item) => item.ordinal)).toEqual([1, 2]);
  expect(middle.map((item) => item.ordinal)).toEqual([3, 4]);
  expect(last.map((item) => item.ordinal)).toEqual([5]);
  expect(queries.messages(timeline, { after: last.at(-1)!.ordinal })).toEqual([]);
});

it("honors the byte budget while returning a single oversized item", () => {
  const queries = new SessionQueries();
  const large = {
    ...message(0),
    markdown: "x".repeat(MAX_ITEM_PAGE_BYTES),
  };
  const timeline = [large, message(1)];
  const first = queries.messages(timeline, { after: 0, limit: 2 });
  expect(first).toEqual([large]);
  const oversizedTail = { ...large, ordinal: 2 };
  const tailState = [message(0), oversizedTail, message(2)];
  expect(queries.messages([message(0), oversizedTail], {})).toEqual([oversizedTail]);
  expect(queries.messages(tailState, { before: 3 })).toEqual([oversizedTail]);
  expect(queries.messages(timeline, { after: first.at(-1)!.ordinal })).toEqual([message(1)]);
});

it("fills tail and earlier pages backward without dropping the latest eligible item", () => {
  const queries = new SessionQueries();
  const timeline = Array.from({ length: 5 }, (_, index) => ({
    ...message(index),
    markdown: "x".repeat(1_500_000),
  }));
  const tail = queries.messages(timeline, {});
  expect(tail).toEqual(timeline.slice(3));
  expect(queries.messages(timeline, { before: 6 })).toEqual(tail);
  const middle = queries.messages(timeline, { before: tail[0]!.ordinal });
  expect(middle).toEqual(timeline.slice(1, 3));
  expect(queries.messages(timeline, { before: middle[0]!.ordinal })).toEqual(timeline.slice(0, 1));
});

it("handles reverse cursor boundaries for empty and populated timelines", () => {
  const queries = new SessionQueries();
  for (const timeline of [[], [message(0)]]) {
    for (const before of [0, 1]) {
      expect(queries.messages(timeline, { before })).toEqual([]);
    }
    expect(() => queries.messages(timeline, { before: timeline.length + 2 })).toThrow(
      expect.objectContaining({ code: "ordinal_out_of_range" }),
    );
  }
});

it("skips unrelated history for latest and after reads", () => {
  let reads = 0;
  const timeline = countedTimeline(10_000, () => reads++);
  const queries = new SessionQueries();
  const latest = queries.messages(timeline, { limit: 10 });
  expect(latest.map((item) => item.id)).toEqual(
    Array.from({ length: 10 }, (_, index) => `item-${9990 + index}`),
  );
  expect(reads).toBe(10);
  reads = 0;
  const page = queries.messages(timeline, { after: 9001, limit: 2 });
  expect(page).toEqual([message(9001), message(9002)]);
  expect(reads).toBe(2);
});

it("defaults to 100 messages and accepts the maximum page length", () => {
  const queries = new SessionQueries();
  const timeline = Array.from({ length: 1001 }, (_, index) => message(index));
  expect(queries.messages(timeline, {})).toHaveLength(100);
  const maximum = queries.messages(timeline, { after: 0, limit: 1000 });
  expect(maximum).toHaveLength(1000);
  expect(queries.messages(timeline, { after: maximum.at(-1)!.ordinal })).toEqual([message(1000)]);
});

it("rejects item limits outside the integer page range", () => {
  const queries = new SessionQueries();
  for (const limit of [0, 1001, 1.5, NaN]) {
    expect(() => queries.messages([], { limit }), String(limit)).toThrow(
      expect.objectContaining({ code: "invalid_query" }),
    );
  }
});

it("fills byte-bounded pages and reads every long UTF-8 message exactly once", () => {
  const queries = new SessionQueries();
  const timeline = Array.from({ length: 10 }, (_, index) => ({
    ...message(index),
    markdown: "界".repeat(333_333),
  }));
  const first = queries.messages(timeline, { after: 0, limit: 200 });
  const second = queries.messages(timeline, {
    limit: 200,
    after: first.at(-1)!.ordinal,
  });
  const last = queries.messages(timeline, {
    limit: 200,
    after: second.at(-1)!.ordinal,
  });
  expect(first).toHaveLength(4);
  expect(second).toHaveLength(4);
  expect(last).toHaveLength(2);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(MAX_ITEM_PAGE_BYTES + 2);
  expect([...first, ...second, ...last]).toEqual(timeline);
});

it("reuses exact byte sizes across immutable snapshots without retaining stale item sizes", () => {
  const queries = new SessionQueries();
  const first = message(0);
  const next = message(1);
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    queries.messages([first], { after: 0 });
    queries.messages([first, next], { after: 0 });
    expect(stringify.mock.calls.filter(([value]) => value === first)).toHaveLength(1);
    const rewritten = { ...first, markdown: "界".repeat(MAX_ITEM_PAGE_BYTES) };
    const page = queries.messages([rewritten, next], {
      after: 0,
    });
    expect(page).toEqual([rewritten]);
  } finally {
    stringify.mockRestore();
  }
});

it("returns the first Claude message after polling an empty session", () => {
  const queries = new SessionQueries();
  const empty = queries.messages([], { after: 0 });
  expect(empty).toEqual([]);
  const state = appendClaudeRecords(createClaudeState("claude"), [
    {
      ordinal: 47,
      value: { type: "user", message: { role: "user", content: "First message" } },
    },
  ]);
  const first = queries.messages(state.timeline, { after: 0 });
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ ordinal: 1, markdown: "First message" });
  expect(
    queries.messages(state.timeline, {
      after: first.at(-1)!.ordinal,
    }),
  ).toEqual([]);
});
