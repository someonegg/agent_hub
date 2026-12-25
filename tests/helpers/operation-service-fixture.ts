import { setImmediate as settlePromises } from "node:timers/promises";

import { vi } from "vitest";

import type { DomainSession } from "../../src/server/domain/session-domain.js";
import type { SessionInteractionService } from "../../src/server/interaction/interaction-service.js";
import { PaneBindingManager } from "../../src/server/interaction/pane-binding-manager.js";
import { SessionRuntime } from "../../src/server/interaction/session-runtime.js";
import type { InteractionTransport } from "../../src/server/interaction/transport.js";
import { OperationService } from "../../src/server/management/operation-service.js";
import type { ManagementSnapshot } from "../../src/server/management/session-manager.js";
import { SessionManagerRegistry } from "../../src/server/management/session-manager.js";
import type { UploadCleanup } from "../../src/server/uploads/store.js";
import { closeAfterEach } from "./cleanup.js";

export const target = {
  socketPath: "/tmp/test.sock",
  sessionName: "ahub-00000000-0000-0000-0000-000000000001",
};

export const flush = () => settlePromises();

export function managementSnapshot(
  value: Pick<ManagementSnapshot, "sessions">,
): ManagementSnapshot {
  return { ...value, byId: new Map(value.sessions.map((session) => [session.id, session])) };
}

export function createSessionFixture(
  bindings: PaneBindingManager,
  id = "session",
  operationId?: string,
): DomainSession {
  if (operationId)
    bindings.submit({
      sessionId: id,
      time: 0,
      ordinal: 1,
      position: 0,
      attempt: { ordinal: 1, valid: true, ...target, operationId },
    });
  return {
    id,
    sourceId: "00000000-0000-4000-8000-000000000001",
    title: "Test",
    archived: false,
    projectDirectory: "/project",
    workingDirectory: "/project",
    createdAt: null,
    updatedAt: null,
    warningCount: 0,
    diagnostics: [],
    origin: {
      sourceType: "codex-jsonl",
      agent: "test",
      runtimeName: "Codex",
      runtimeVersion: null,
    },
  };
}

export function setupOperationService(managementWaitMs = 30, uploads?: UploadCleanup) {
  const bindings = new PaneBindingManager();
  let snapshot = managementSnapshot({ sessions: [] });
  let now = 0;
  const reader = { managementSnapshot: vi.fn(async () => snapshot) };
  const interaction = {
    setBusy: vi.fn(),
    resolveTarget: vi.fn(async () => null as typeof target | null),
    killTarget: vi.fn(async () => undefined),
    sendExitKeys: vi.fn<SessionInteractionService["sendExitKeys"]>(async () => undefined),
    inspectTarget: vi.fn(async () => "exited" as "exited" | "alive"),
    matchesTarget: vi.fn(async () => true),
    describe: vi.fn(async () => ({
      supported: true as const,
      activity: "unknown" as const,
      supersededBySessionId: null,
      attachCommand: null,
      state: "connected" as const,
    })),
  };
  const manager = {
    isValidNativeId: vi.fn((_nativeId: string) => true),
    resolveDirectory: vi.fn(async (directory: string) => ({ directory })),
    launch: vi.fn(async () => target),
    exitSteps: () => [{ steps: [{ keys: ["C-c"] as const, delayMs: 0 }], delayMs: 0 }],
    archive: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
  const registry = new SessionManagerRegistry("test").register("test", manager);
  const resolveTarget = vi.fn<InteractionTransport["resolveTarget"]>(async () => null);
  const runtime = new SessionRuntime({ resolveTarget }, registry, bindings);
  const service = closeAfterEach(
    new OperationService(reader, interaction, registry, {
      now: () => now,
      waitMs: {
        create: 300_000,
        archive: managementWaitMs,
        delete: managementWaitMs,
      },
      bindings,
      runtime,
      uploads,
    }),
  );
  return {
    service,
    manager,
    registry,
    runtime,
    bindings,
    session: (id?: string, operationId?: string) => createSessionFixture(bindings, id, operationId),
    probe: resolveTarget,
    reader,
    interaction,
    set: (next: Pick<ManagementSnapshot, "sessions">) => {
      snapshot = managementSnapshot(next);
    },
    time: (value: number) => {
      now = value;
    },
  };
}
