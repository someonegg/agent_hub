import { describe, expect, it } from "vitest";

import { SessionApiMapper } from "../../src/server/api/session-api-mapper.js";
import { createUpdateRevision } from "../../src/server/updates/update-revision.js";
import { domainSession } from "../helpers/session-fixtures.js";

const session = domainSession({
  id: "session-one",
  sourceId: "private-source-id",
  origin: {
    sourceType: "test",
    agent: "test-source",
    runtimeName: "Test Agent",
    runtimeVersion: "1.0.0",
  },
  title: "Session one",
  workingDirectory: "/project",
  projectDirectory: "/project",
  createdAt: "2026-07-28T00:00:00Z",
  updatedAt: "2026-07-28T01:00:00Z",
  warningCount: 1,
  diagnostics: [
    {
      code: "partial",
      severity: "warning",
      message: "Partial",
      ordinal: 2,
    },
  ],
});

describe("session API mapping", () => {
  it("maps compact catalog records and independent, immutable details", () => {
    const mapper = new SessionApiMapper();
    const catalog = mapper.list([session]);
    expect(catalog.sessions[0]).toEqual({
      id: session.id,
      sourceId: session.sourceId,
      agent: session.origin.agent,
      title: session.title,
      projectDirectory: "/project",
      status: "normal",
      updatedAt: session.updatedAt,
    });
    const detail = mapper.sessionDetail(session);
    expect(detail).toEqual({
      resume: { allowed: false, reason: "Runtime validation unavailable" },
      id: session.id,
      origin: session.origin,
      title: session.title,
      workingDirectory: "/project",
      projectDirectory: "/project",
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      status: "normal",
      sourceId: session.sourceId,
    });
    expect(detail).not.toHaveProperty("diagnostics");
    expect(detail).not.toHaveProperty("warningCount");
    expect(session.diagnostics[0]!.message).toBe("Partial");
    expect(detail.origin).not.toBe(session.origin);
    expect(detail.origin).not.toHaveProperty("formatVersion");
    expect(detail.origin.runtimeVersion).toBe("1.0.0");
  });

  it("includes every adapter session project", () => {
    const catalog = new SessionApiMapper().list([
      session,
      { ...session, id: "two", projectDirectory: "/other" },
    ]);
    expect(catalog.projects).toEqual([{ directory: "/other" }, { directory: "/project" }]);
    expect(catalog.sessions).toHaveLength(2);
  });

  it("resolves display titles consistently and falls back to the original title", () => {
    const mapper = new SessionApiMapper(() => "Index title");
    const detail = mapper.sessionDetail(session);
    expect(mapper.list([session]).sessions[0]!.title).toBe("Index title");
    expect(detail.title).toBe("Index title");
    expect(detail).not.toHaveProperty("nickname");
    expect(new SessionApiMapper().sessionDetail(session).title).toBe(session.title);
  });

  it("hashes resolved titles and effective status while excluding timestamps", () => {
    const mapper = new SessionApiMapper(() => "Index title");
    const baseline = mapper.list([session]).revision;
    expect(mapper.list([{ ...session, updatedAt: "later" }]).revision).toBe(baseline);
    expect(new SessionApiMapper(() => "Renamed").list([session]).revision).not.toBe(baseline);
    const live = new Map([[session.id, "live" as const]]);
    const liveRevision = mapper.list([session], live).revision;
    expect(liveRevision).not.toBe(baseline);
    expect(mapper.list([{ ...session, archived: true }], live).revision).toBe(liveRevision);
    expect(mapper.list([session], new Map()).revision).toBe(baseline);
  });

  it("maps contextWindow on session details only and excludes it from update revisions", () => {
    const mapper = new SessionApiMapper();
    const withContext = {
      ...session,
      contextWindow: { currentTokens: 28500, maxTokens: 258400 },
    };
    expect(mapper.list([withContext]).sessions[0]).not.toHaveProperty("contextWindow");
    const detailA = mapper.sessionDetail(withContext);
    expect(detailA.contextWindow).toEqual({ currentTokens: 28500, maxTokens: 258400 });

    const detailB = mapper.sessionDetail({
      ...session,
      contextWindow: { currentTokens: 42000, maxTokens: 258400 },
    });
    const interaction = { supported: false as const, attachCommand: null };
    expect(createUpdateRevision(detailA, interaction, 3)).toBe(
      createUpdateRevision(detailB, interaction, 3),
    );
  });
});
