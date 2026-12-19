import {
  IdentityResolver,
  type SessionMetadata,
} from "../../src/server/adapters/codex/identity-resolver.js";
import type { RolloutDescriptor } from "../../src/server/adapters/codex/rollout-descriptor.js";
import { DefaultSessionNormalizer } from "../../src/server/adapters/codex/session-normalizer.js";
import type { DecodedRecord } from "../../src/server/adapters/shared/jsonl-decoder.js";
import type { DomainDiagnostic } from "../../src/server/domain/session-domain.js";

export function normalizeRecords(
  id: string,
  records: DecodedRecord[],
  metadata: Partial<SessionMetadata> = {},
) {
  return normalizeDecoded(
    decodedRollout(id, records),
    sessionMetadata({ ...metadata, threadId: metadata.threadId ?? id }),
  );
}

export function decodedRollout(id: string, records: DecodedRecord[]): DecodedRollout {
  return {
    descriptor: {
      id,
      path: `/synthetic/rollout-${id}.jsonl`,
      sourceRelativePath: `sessions/rollout-${id}.jsonl`,
      archived: false,
      size: 1,
      mtimeMs: 1,
    },
    diagnostics: [],
    records,
  };
}

export function sessionMetadata(
  overrides: Partial<SessionMetadata & { threadId: string }> = {},
): SessionMetadata & { threadId: string } {
  return {
    threadId: "test-native-id",
    runtimeVersion: null,
    title: null,
    workingDirectory: null,
    projectDirectory: null,
    createdAt: null,
    updatedAt: null,
    excluded: false,
    archived: false,
    ...overrides,
  };
}

interface DecodedRollout {
  descriptor: RolloutDescriptor;
  records: DecodedRecord[];
  diagnostics: DomainDiagnostic[];
}
export function resolveIdentity(decoded: DecodedRollout) {
  const resolver = new IdentityResolver();
  return resolver.metadata(resolver.append(resolver.create(decoded.descriptor), decoded.records));
}
export function normalizeDecoded(decoded: DecodedRollout, metadata: SessionMetadata) {
  const normalizer = new DefaultSessionNormalizer();
  return normalizer.materialize(
    normalizer.append(normalizer.create(decoded.descriptor), decoded.records, decoded.diagnostics),
    { ...metadata, threadId: metadata.threadId ?? "test-native-id" },
    { sourceType: "codex", agent: "codex", runtimeName: "Codex", runtimeVersion: null },
  );
}
