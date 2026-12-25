import type { DomainSession, NormalizedSession } from "../../src/server/domain/session-domain.js";
import type { UpdateRevision } from "../../src/shared/api-contract.js";
import type { SessionDetail } from "../../src/shared/domain.js";

export function testUpdateRevision(value = "test-revision"): UpdateRevision {
  return value as UpdateRevision;
}

export function sessionDetail(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: "session",
    origin: {
      sourceType: "test",
      agent: "test",
      runtimeName: "Test",
      runtimeVersion: null,
    },
    title: "Session",
    workingDirectory: null,
    projectDirectory: null,
    createdAt: null,
    updatedAt: null,
    status: "normal",
    resume: { allowed: false, reason: "Unavailable" },
    sourceId: "session",
    ...overrides,
  };
}

export function domainSession(overrides: Partial<DomainSession> = {}): DomainSession {
  const { status: _status, resume: _resume, ...session } = sessionDetail();
  return { ...session, archived: false, diagnostics: [], warningCount: 0, ...overrides };
}

export function normalizedSession(overrides: Partial<DomainSession> = {}): NormalizedSession {
  return {
    session: domainSession(overrides),
    timeline: [],
  };
}
