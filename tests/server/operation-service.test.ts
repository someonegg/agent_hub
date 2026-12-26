import { describe, expect, it, vi } from "vitest";

import { attachCommand } from "../../src/server/interaction/tmux-launcher.js";
import { SessionLaunchError } from "../../src/server/management/session-manager.js";
import {
  flush,
  setupOperationService as setup,
  target,
} from "../helpers/operation-service-fixture.js";

describe("observed management operations", () => {
  it("deduplicates requests and binds concurrent creations only by marker and launched target", async () => {
    const { service, manager, set, session } = setup();
    const input = { projectDirectory: "/project", worktree: false, requestId: "request-one" };
    expect(() => service.create({ ...input, model: " " })).toThrow(/model must/);
    expect(() => service.create({ ...input, effort: "none" as unknown as "high" })).toThrow(
      /effort must/,
    );
    expect(() => service.create({ ...input, taskName: "bad\nname" })).toThrow(/Task name/);
    const launch = { ...input, model: "first-model", effort: "high" } as const;
    const a = service.create(launch);
    expect(service.create({ ...launch, model: " first-model " }).operationId).toBe(a.operationId);
    for (const changed of [
      { model: "other-model" },
      { effort: "max" },
      { worktree: true },
    ] as const)
      expect(() => service.create({ ...launch, ...changed })).toThrow(/different parameters/);
    const b = service.create({ ...input, requestId: "request-two" });
    await flush();
    set({ sessions: [session("second", b.operationId), session("unrelated")] });
    await service.poll();
    expect((await service.get(a.operationId))?.status).toBe("pending");
    expect(await service.get(b.operationId)).toMatchObject({
      status: "succeeded",
      sessionId: "second",
    });
    set({ sessions: [session("first", a.operationId)] });
    await service.poll();
    expect(await service.get(a.operationId)).toMatchObject({
      status: "succeeded",
      sessionId: "first",
    });
    expect(manager.launch).toHaveBeenCalledTimes(2);
  });
  it("retains unknown request deduplication until 30 minutes after completion", async () => {
    const { service, manager, time } = setup();
    const input = {
      projectDirectory: "/project",
      worktree: false,
      requestId: "retained-request",
    };
    const op = service.create(input);
    expect(service.create(input).operationId).toBe(op.operationId);
    await flush();
    const finishedAt = 300_000;
    time(finishedAt);
    await service.poll();
    const completed = await service.get(op.operationId);
    expect(completed).toMatchObject({ status: "unknown" });
    const expiresAt = Date.parse(completed!.updatedAt) + 30 * 60_000;
    for (const timestamp of [Date.parse(completed!.updatedAt), expiresAt - 1]) {
      time(timestamp);
      expect(service.create(input)).toEqual(completed);
      expect(() => service.create({ ...input, worktree: true })).toThrow(
        expect.objectContaining({ status: 409 }),
      );
      expect(() => service.create({ ...input, projectDirectory: "/other" })).toThrow(
        expect.objectContaining({ status: 409 }),
      );
      await flush();
      expect(manager.launch).toHaveBeenCalledTimes(1);
    }
    const explicit = service.create({ ...input, requestId: "explicit-new-request" });
    expect(explicit.operationId).not.toBe(op.operationId);
    await flush();
    expect(manager.launch).toHaveBeenCalledTimes(2);
    time(expiresAt);
    // Submission itself must prune, without relying on a prior query or timer tick.
    const fresh = service.create(input);
    expect(fresh.operationId).not.toBe(op.operationId);
    expect(await service.get(op.operationId)).toBeNull();
    await flush();
    expect(manager.launch).toHaveBeenCalledTimes(3);
    time(expiresAt + 1);
    expect(service.create(input).operationId).toBe(fresh.operationId);
    expect(manager.launch).toHaveBeenCalledTimes(3);
  });
  it("explains conflict, wrong target, binding failure, and wrong project without guessing", async () => {
    for (const scenario of [
      "conflict",
      "wrong-target",
      "binding-failure",
      "wrong-project",
    ] as const) {
      const { service, set, interaction, bindings, session } = setup();
      try {
        const op = service.create({
          projectDirectory: "/project",
          worktree: false,
          requestId: "request-one",
        });
        await flush();
        let record = session("one", op.operationId);
        if (scenario === "wrong-target")
          bindings.submit({
            sessionId: record.id,
            time: 1,
            ordinal: 2,
            position: 0,
            attempt: {
              ordinal: 2,
              valid: true,
              ...target,
              sessionName: "ahub-00000000-0000-0000-0000-000000000999",
              operationId: op.operationId,
            },
          });
        if (scenario === "wrong-project") record = { ...record, projectDirectory: "/other" };
        if (scenario === "binding-failure")
          interaction.describe.mockResolvedValue({
            supported: true,
            activity: null,
            supersededBySessionId: null,
            attachCommand: null,
            state: "disconnected",
          } as never);
        set({
          sessions: scenario === "conflict" ? [record, session("two", op.operationId)] : [record],
        });
        await service.poll();
        expect(await service.get(op.operationId)).toMatchObject({
          status: "unknown",
          error: expect.any(String),
          attachCommand: attachCommand(target.socketPath, target.sessionName),
        });
      } finally {
        service.close();
      }
    }
  });
  it("defaults permission mode, forwards auto/yolo, and includes it in request deduplication", async () => {
    for (const mode of ["auto", "yolo"] as const) {
      const { service, manager } = setup();
      try {
        const input = {
          projectDirectory: "/project",
          worktree: false,
          requestId: "permission-request",
        };
        const first = service.create(input);
        expect(service.create({ ...input, permissionMode: "default" })).toEqual(first);
        expect(() => service.create({ ...input, permissionMode: mode })).toThrow(
          /different parameters/,
        );
        await flush();
        expect(manager.launch).toHaveBeenLastCalledWith({
          operationId: first.operationId,
          workingDirectory: "/project",
          worktree: false,
          permissionMode: "default",
          projectDirectory: "/project",
        });
        const second = service.create({
          ...input,
          requestId: "permission-enabled",
          permissionMode: mode,
        });
        await flush();
        expect(manager.launch).toHaveBeenLastCalledWith({
          operationId: second.operationId,
          workingDirectory: "/project",
          worktree: false,
          permissionMode: mode,
          projectDirectory: "/project",
        });
      } finally {
        service.close();
      }
    }
  });
  it("keeps timeout terminal and never relaunches on queries", async () => {
    const { service, manager, set, time, session } = setup();
    const op = service.create({
      projectDirectory: "/project",
      worktree: true,
      requestId: "request-one",
    });
    await flush();
    await service.poll();
    time(300_001);
    await service.poll();
    expect((await service.get(op.operationId))?.status).toBe("unknown");
    await service.poll();
    set({ sessions: [session("late", op.operationId)] });
    expect(await service.get(op.operationId)).toMatchObject({ status: "unknown", sessionId: null });
    expect(manager.launch).toHaveBeenCalledTimes(1);
    expect(await setup().service.get(op.operationId)).toBeNull();
  });
  it("archives unbound sessions and deletes sessions", async () => {
    const { service, manager, set, interaction, session } = setup();
    const record = {
      ...session(),
      diagnostics: [
        { code: "partial", severity: "warning" as const, message: "Partial", ordinal: null },
      ],
    };
    set({ sessions: [record] });
    interaction.describe.mockResolvedValue({
      supported: true,
      activity: null,
      supersededBySessionId: null,
      attachCommand: null,
      state: "unbound",
    } as never);
    const archive = service.manage("archive", "session");
    await flush();
    expect(manager.archive).toHaveBeenCalledOnce();
    set({ sessions: [{ ...record, archived: true }] });
    await service.poll();
    expect((await service.get(archive.operationId))?.status).toBe("succeeded");
    set({ sessions: [session()] });
    const deletion = service.manage("delete", "session");
    await flush();
    expect((await service.get(deletion.operationId))?.status).toBe("pending");
    expect(manager.archive).toHaveBeenCalledOnce();
    expect(manager.delete).toHaveBeenCalledWith(record.sourceId);
    set({ sessions: [] });
    await service.poll();
    expect((await service.get(deletion.operationId))?.status).toBe("succeeded");
  });
  it("merges the same operation, rejects conflicts, and allows a new request after completion", async () => {
    const { service, manager, set, session } = setup();
    set({ sessions: [session()] });
    const archive = service.manage("archive", "session");
    expect(service.manage("archive", "session").operationId).toBe(archive.operationId);
    expect(() => service.manage("delete", "session")).toThrow(/running/);
    await flush();
    set({ sessions: [{ ...session(), archived: true }] });
    await service.poll();
    const fresh = service.manage("archive", "session");
    await flush();
    expect(fresh.operationId).not.toBe(archive.operationId);
    expect(await service.get(fresh.operationId)).toMatchObject({ status: "succeeded" });
    expect(manager.archive).toHaveBeenCalledOnce();
    set({ sessions: [] });
    const deletion = service.manage("delete", "session");
    await flush();
    expect(await service.get(deletion.operationId)).toMatchObject({ status: "succeeded" });
    expect(manager.delete).not.toHaveBeenCalled();
  });
  it("never accepts read failures as deletion evidence", async () => {
    const { service, set, reader, time, session } = setup();
    set({ sessions: [{ ...session(), archived: true }] });
    const op = service.manage("delete", "session");
    await flush();
    reader.managementSnapshot.mockRejectedValueOnce(new Error("read failed"));
    await service.poll();
    expect((await service.get(op.operationId))?.status).toBe("pending");
    time(31);
    await service.poll();
    expect((await service.get(op.operationId))?.status).toBe("unknown");
    set({ sessions: [] });
    expect((await service.get(op.operationId))?.status).toBe("unknown");
  });
});

it("starts the binding budget after launch and exposes attach only after 30 seconds", async () => {
  const { service, manager, time } = setup();
  let launched!: (value: typeof target) => void;
  manager.launch.mockImplementation(
    () =>
      new Promise((resolve) => {
        launched = resolve;
      }),
  );
  const input = { projectDirectory: "/project", worktree: false, requestId: "timing-request" };
  const op = service.create(input);
  await flush();
  time(400_000);
  await service.poll();
  expect(await service.get(op.operationId)).toMatchObject({
    status: "pending",
    attachCommand: null,
  });
  launched(target);
  await flush();
  time(429_999);
  await service.poll();
  expect((await service.get(op.operationId))?.attachCommand).toBeNull();
  time(430_000);
  await service.poll();
  const expectedAttach = attachCommand(target.socketPath, target.sessionName);
  expect(await service.get(op.operationId)).toMatchObject({
    status: "pending",
    attachCommand: expectedAttach,
  });
  const attached = await service.get(op.operationId);
  expect(attached?.updatedAt).toBe(new Date(430_000).toISOString());
  time(431_000);
  await service.poll();
  expect(await service.get(op.operationId)).toEqual(attached);
  time(700_000);
  await service.poll();
  expect(await service.get(op.operationId)).toMatchObject({
    status: "unknown",
    attachCommand: expectedAttach,
  });
  expect(service.create(input)).toEqual(await service.get(op.operationId));
});

it("expires a hung observation and prevents its late return from advancing or releasing a new operation", async () => {
  const { service, interaction, manager, set, time, session } = setup();
  set({ sessions: [session()] });
  interaction.resolveTarget.mockResolvedValue(target);
  let resolve!: (state: "exited") => void;
  interaction.inspectTarget.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const old = service.manage("archive", "session");
  await flush();
  time(31);
  await service.poll();
  expect(await service.get(old.operationId)).toMatchObject({ status: "unknown" });
  interaction.inspectTarget.mockResolvedValue("alive");
  const fresh = service.manage("archive", "session");
  await flush();
  const busyCalls = interaction.setBusy.mock.calls.length;
  resolve("exited");
  await flush();
  expect(manager.archive).not.toHaveBeenCalled();
  expect(interaction.setBusy).toHaveBeenCalledTimes(busyCalls);
  expect(await service.get(fresh.operationId)).toMatchObject({ status: "pending" });
  expect(await service.get(old.operationId)).toMatchObject({ status: "unknown" });
});

it("delegates duplicate native identities to the adapter", async () => {
  const { service, interaction, manager, set, session } = setup();
  set({ sessions: [session(), session("duplicate")] });
  const op = service.manage("archive", "session");
  await flush();
  expect(manager.archive).toHaveBeenCalled();
  expect(interaction.sendExitKeys).not.toHaveBeenCalled();
  expect(await service.get(op.operationId)).toMatchObject({ status: "pending" });
});

it("preserves explicit launch outcomes and deduplicates", async () => {
  for (const outcome of ["not_started", "unknown"] as const) {
    const { service, manager } = setup();
    try {
      const attach = outcome === "unknown" ? "tmux attach-session -t '=ahub-test:'" : null;
      manager.launch.mockRejectedValueOnce(
        new SessionLaunchError(outcome, "launch error", attach, target),
      );
      const input = { projectDirectory: "/project", worktree: false, requestId: "launch-outcome" };
      const op = service.create(input);
      await flush();
      const result = await service.get(op.operationId);
      expect(result).toMatchObject({
        status: outcome === "unknown" ? "unknown" : "failed",
        attachCommand: attach,
      });
      expect(service.create(input)).toEqual(result);
      await service.poll();
      expect(manager.launch).toHaveBeenCalledOnce();
    } finally {
      service.close();
    }
  }
});

it("updates public phase timestamps only on changes and freezes terminal results", async () => {
  const { service, manager, interaction, set, time, session } = setup();
  set({ sessions: [session()] });
  interaction.resolveTarget.mockResolvedValue(target);
  interaction.inspectTarget.mockResolvedValue("alive");
  let exit!: (value?: undefined) => void;
  interaction.sendExitKeys.mockImplementation(
    () =>
      new Promise<undefined>((resolve) => {
        exit = resolve;
      }),
  );
  time(1);
  const op = service.manage("archive", "session");
  await flush();
  expect(await service.get(op.operationId)).toMatchObject({
    phase: "sending_exit",
    updatedAt: new Date(1).toISOString(),
  });
  time(2);
  exit();
  await flush();
  expect(await service.get(op.operationId)).toMatchObject({
    phase: "waiting_exit",
    updatedAt: new Date(2).toISOString(),
  });
  time(3);
  await service.poll();
  expect((await service.get(op.operationId))?.updatedAt).toBe(new Date(2).toISOString());
  let archived!: (value?: undefined) => void;
  manager.archive.mockImplementation(
    () =>
      new Promise<undefined>((resolve) => {
        archived = resolve;
      }),
  );
  interaction.inspectTarget.mockResolvedValue("exited");
  time(4);
  const checking = service.poll();
  await flush();
  expect(await service.get(op.operationId)).toMatchObject({
    phase: "archiving",
    updatedAt: new Date(4).toISOString(),
  });
  time(5);
  archived();
  await checking;
  expect(await service.get(op.operationId)).toMatchObject({
    phase: "confirming_archive",
    updatedAt: new Date(5).toISOString(),
  });
  time(6);
  set({ sessions: [{ ...session(), archived: true }] });
  await service.poll();
  const result = await service.get(op.operationId);
  expect(result).toMatchObject({ status: "succeeded", updatedAt: new Date(6).toISOString() });
  time(7);
  await service.poll();
  service.close();
  expect(await service.get(op.operationId)).toEqual(result);
});

it("isolates creation association and fingerprints the selected source", async () => {
  const { service, manager, registry, set, interaction, session } = setup();
  const other = {
    ...manager,
    launch: vi.fn(async () => target),
    archive: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
  registry.register("other", other);
  const input = { projectDirectory: "/project", worktree: false, requestId: "multi-agent-create" };
  expect(() => service.create({ ...input, agent: "missing" })).toThrow("Unknown agent");
  const operation = service.create({ ...input, agent: "other" });
  expect(() => service.create({ ...input, agent: "test" })).toThrow("different parameters");
  await flush();
  expect(other.launch).toHaveBeenCalledTimes(1);
  expect(manager.launch).not.toHaveBeenCalled();
  const wrong = session("wrong-agent", operation.operationId);
  set({ sessions: [wrong] });
  await service.poll();
  expect((await service.get(operation.operationId))!.status).toBe("pending");
  expect(interaction.describe).not.toHaveBeenCalled();
  const candidate = session("right-agent", operation.operationId);
  const correct = { ...candidate, origin: { ...candidate.origin, agent: "other" } };
  set({ sessions: [wrong, correct] });
  await service.poll();
  expect((await service.get(operation.operationId))!.sessionId).toBe(correct.id);
});

describe("safe resume operations", () => {
  function resumable(sourceId?: string) {
    const f = setup();
    const base = f.session("original");
    const original = sourceId === undefined ? base : { ...base, sourceId };
    f.bindings.submit({
      sessionId: original.id,
      time: 1,
      ordinal: 1,
      position: 0,
      attempt: { valid: true, ordinal: 1, ...target },
    });
    f.set({ sessions: [original] });
    return { ...f, original };
  }
  const request = { resumeSessionId: "original", requestId: "resume-request-one" };

  it("shares session occupancy, request idempotency, and observes the original session binding", async () => {
    const f = resumable("native:会话/42%");
    const launch = { ...request, model: "first-model", effort: "high" } as const;
    const op = f.service.create(launch);
    expect(op).toMatchObject({ type: "create", mode: "resume", sessionId: "original" });
    expect(f.service.create({ ...launch, model: " first-model " }).operationId).toBe(
      op.operationId,
    );
    for (const changed of [{ model: "other-model" }, { effort: "max" }] as const)
      expect(() => f.service.create({ ...launch, ...changed })).toThrow(/different parameters/);
    expect(() => f.service.create({ ...request, requestId: "resume-request-two" })).toThrow(
      /Another management/,
    );
    expect(() => f.service.manage("exit", "original")).toThrow(/Another management/);
    expect(() => f.service.manage("archive", "original")).toThrow(/Another management/);
    await flush();
    expect(f.manager.launch).toHaveBeenCalledWith({
      operationId: op.operationId,
      workingDirectory: "/project",
      worktree: false,
      permissionMode: "default",
      model: "first-model",
      effort: "high",
      resumeNativeId: f.original.sourceId,
      projectDirectory: f.original.projectDirectory,
    });
    expect(f.manager.resolveDirectory).toHaveBeenCalledTimes(1);
    expect(f.reader.managementSnapshot).toHaveBeenCalledTimes(1);
    expect(f.manager.isValidNativeId).toHaveBeenCalledTimes(1);
    f.bindings.submit({
      sessionId: "original",
      time: 2,
      ordinal: 2,
      position: 0,
      attempt: { valid: true, ordinal: 2, ...target, operationId: op.operationId },
    });
    await f.service.poll();
    expect(await f.service.get(op.operationId)).toMatchObject({
      status: "succeeded",
      sessionId: "original",
      target,
    });
    expect(f.interaction.setBusy).toHaveBeenLastCalledWith("original", false);
  });

  it("resumes the original public session even when another session shares its native ID", async () => {
    const f = resumable();
    const duplicate = { ...f.original, id: "duplicate" };
    f.set({ sessions: [f.original, duplicate] });
    const op = f.service.create(request);
    await flush();
    expect(f.manager.launch).toHaveBeenCalledWith(
      expect.objectContaining({ resumeNativeId: f.original.sourceId }),
    );
    f.bindings.submit({
      sessionId: "original",
      time: 2,
      ordinal: 2,
      position: 0,
      attempt: { valid: true, ordinal: 2, ...target, operationId: op.operationId },
    });
    await f.service.poll();
    expect(await f.service.get(op.operationId)).toMatchObject({
      status: "succeeded",
      sessionId: "original",
    });
  });

  it("launches an unbound session through the existing resume operation", async () => {
    const f = setup();
    const original = f.session("original");
    f.set({ sessions: [original] });
    const op = f.service.create(request);
    await flush();
    expect(f.manager.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: op.operationId,
        resumeNativeId: original.sourceId,
        projectDirectory: "/project",
      }),
    );
  });

  it("rejects resume before launch when pre-launch guards fail", async () => {
    {
      const f = resumable();
      try {
        f.manager.isValidNativeId.mockReturnValue(false);
        const op = f.service.create(request);
        await flush();
        expect(await f.service.get(op.operationId)).toMatchObject({ status: "failed" });
        expect(f.manager.isValidNativeId).toHaveBeenCalledWith(f.original.sourceId);
        expect(f.manager.launch).not.toHaveBeenCalled();
      } finally {
        f.service.close();
      }
    }

    {
      const f = resumable();
      try {
        f.service.manage("archive", "original");
        expect(() => f.service.create(request)).toThrow(/Another management/);
      } finally {
        f.service.close();
      }
    }

    {
      const f = resumable();
      try {
        f.manager.resolveDirectory.mockImplementationOnce(async () => {
          f.bindings.submit({
            sessionId: "original",
            time: 3,
            ordinal: 3,
            position: 0,
            attempt: { valid: false, ordinal: 3 },
          });
          return { directory: "/project" };
        });
        const op = f.service.create(request);
        await flush();
        expect((await f.service.get(op.operationId))?.status).toBe("failed");
        expect(f.manager.launch).not.toHaveBeenCalled();
        expect(f.reader.managementSnapshot).toHaveBeenCalledTimes(1);
      } finally {
        f.service.close();
      }
    }

    {
      const f = resumable();
      try {
        f.manager.resolveDirectory.mockImplementationOnce(async () => {
          f.service.close();
          return { directory: "/project" };
        });
        f.service.create(request);
        await flush();
        expect(f.manager.launch).not.toHaveBeenCalled();
      } finally {
        f.service.close();
      }
    }

    {
      const f = resumable();
      try {
        f.set({ sessions: [{ ...f.original, archived: true }] });
        const op = f.service.create(request);
        await flush();
        expect((await f.service.get(op.operationId))?.status).toBe("failed");
        expect(f.manager.launch).not.toHaveBeenCalled();
      } finally {
        f.service.close();
      }
    }
  });

  it("does not associate a resumed operation with a different session", async () => {
    const f = resumable();
    const op = f.service.create(request);
    await flush();
    f.set({ sessions: [f.original, f.session("unexpected", op.operationId)] });
    await f.service.poll();
    expect((await f.service.get(op.operationId))?.status).toBe("unknown");
  });

  it("retains unknown target/attach information and deduplicates only the same requestId", async () => {
    const f = resumable();
    f.manager.launch.mockRejectedValueOnce(
      new SessionLaunchError("unknown", "timeout", "tmux attach", {
        ...target,
        sessionName: "ahub-00000000-0000-0000-0000-000000000099",
      }),
    );
    f.probe.mockImplementation(async () => null);
    const op = f.service.create(request);
    await flush();
    expect(await f.service.get(op.operationId)).toMatchObject({
      status: "unknown",
      attachCommand: "tmux attach",
      target: { sessionName: "ahub-00000000-0000-0000-0000-000000000099" },
    });
    // The original pane is dead; the previous unknown launch is not an extra gate.
    f.probe.mockImplementation(async (attempt) =>
      attempt.valid && attempt.sessionName === "ahub-00000000-0000-0000-0000-000000000099"
        ? { ...target, sessionName: "ahub-00000000-0000-0000-0000-000000000099" }
        : null,
    );
    expect(f.service.create(request).operationId).toBe(op.operationId);
    const retry = f.service.create({ ...request, requestId: "resume-request-new" });
    await flush();
    expect((await f.service.get(retry.operationId))?.status).toBe("pending");
    expect(f.manager.launch).toHaveBeenCalledTimes(2);
  });

  it("allows a new request after an unknown launch without a known target", async () => {
    const f = resumable();
    f.manager.launch.mockRejectedValueOnce(
      new SessionLaunchError("unknown", "timeout", "tmux attach"),
    );
    const op = f.service.create(request);
    await flush();
    expect((await f.service.get(op.operationId))?.status).toBe("unknown");
    expect(f.service.create(request).operationId).toBe(op.operationId);
    const retry = f.service.create({ ...request, requestId: "resume-request-new" });
    await flush();
    expect((await f.service.get(retry.operationId))?.status).toBe("pending");
    expect(f.manager.launch).toHaveBeenCalledTimes(2);
  });

  it("uses the original agent and forwards permission mode on resume", async () => {
    for (const mode of ["default", "auto", "yolo"] as const) {
      const f = resumable();
      try {
        f.registry.register("other", { ...f.manager });
        const op = f.service.create({ ...request, permissionMode: mode });
        await flush();
        expect(f.manager.launch).toHaveBeenCalledWith({
          operationId: op.operationId,
          workingDirectory: "/project",
          worktree: false,
          permissionMode: mode,
          resumeNativeId: f.original.sourceId,
          projectDirectory: f.original.projectDirectory,
        });
        expect(() => f.service.create({ ...request, projectDirectory: "/other" } as never)).toThrow(
          /only/,
        );
      } finally {
        f.service.close();
      }
    }
  });
});

it("defaults to the first configured agent and resolves explicit nicknames without fallback", async () => {
  const { service, manager, registry } = setup();
  const other = { ...manager, launch: vi.fn(async () => target) };
  registry.register("secondary", other);
  const input = { projectDirectory: "/project", worktree: false, requestId: "default-agent-test" };
  service.create(input);
  service.create({ ...input, requestId: "explicit-agent-test", agent: "secondary" });
  expect(() => service.create({ ...input, agent: "missing" })).toThrow("Unknown agent");
  await flush();
  expect(manager.launch).toHaveBeenCalledOnce();
  expect(other.launch).toHaveBeenCalledOnce();
});

it("rejects empty and duplicate management agent nicknames", () => {
  const { manager, registry } = setup();
  expect(() => registry.register(" ", manager)).toThrow("Empty agent nickname");
  expect(() => registry.register("test", manager)).toThrow("Duplicate agent nickname");
});

it("prunes batches while retaining recent results and active request identities", async () => {
  const { service, manager, time } = setup();
  manager.launch.mockRejectedValue(new Error("failed"));
  const inputs = Array.from({ length: 40 }, (_, index) => ({
    projectDirectory: "/project",
    worktree: false,
    requestId: `batch-request-${index}`,
  }));
  const old = inputs.map((input) => service.create(input));
  await flush();
  time(30 * 60_000 - 1);
  const recentInput = { ...inputs[0]!, requestId: "recent-request" };
  const recent = service.create(recentInput);
  await flush();
  manager.launch.mockImplementation(() => new Promise(() => {}));
  const activeInput = { ...inputs[0]!, requestId: "active-request" };
  const active = service.create(activeInput);
  time(30 * 60_000);
  for (const operation of old) expect(await service.get(operation.operationId)).toBeNull();
  expect(service.create(recentInput).operationId).toBe(recent.operationId);
  expect(service.create(activeInput).operationId).toBe(active.operationId);
  expect(() => service.create({ ...activeInput, worktree: true })).toThrow(
    expect.objectContaining({ status: 409 }),
  );
  for (const [index, input] of inputs.entries())
    expect(service.create(input).operationId).not.toBe(old[index]!.operationId);
});

describe("creation project and working directories", () => {
  it("defaults the working directory to the project and normalizes idempotency", async () => {
    const f = setup();
    const input = { projectDirectory: "/project", worktree: false, requestId: "directories" };
    const op = f.service.create(input);
    expect(f.service.create({ ...input, workingDirectory: "/project" })).toEqual(op);
    expect(() => f.service.create({ ...input, workingDirectory: "/other" })).toThrow(
      /different parameters/,
    );
    expect(() => f.service.create({ ...input, projectDirectory: "/other" })).toThrow(
      /different parameters/,
    );
    await flush();
    expect(f.manager.resolveDirectory).toHaveBeenCalledTimes(1);
    expect(f.manager.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        workingDirectory: "/project",
        projectDirectory: "/project",
      }),
    );
  });

  it("launches a worktree in an independent working directory", async () => {
    const f = setup();
    f.manager.resolveDirectory.mockImplementation(async (directory) => ({
      directory: directory + "/real",
    }));
    const op = f.service.create({
      projectDirectory: "/project",
      workingDirectory: "/existing-worktree",
      worktree: true,
      requestId: "split-directories",
    });
    await flush();
    expect(f.manager.resolveDirectory.mock.calls).toEqual([["/project"], ["/existing-worktree"]]);
    expect(f.manager.launch).toHaveBeenCalledWith({
      operationId: op.operationId,
      workingDirectory: "/existing-worktree/real",
      projectDirectory: "/project/real",
      worktree: true,
      permissionMode: "default",
    });
    f.set({
      sessions: [
        {
          ...f.session("created", op.operationId),
          workingDirectory: "/existing-worktree/real",
          projectDirectory: "/project/real",
        },
      ],
    });
    await f.service.poll();
    expect(await f.service.get(op.operationId)).toMatchObject({
      status: "succeeded",
      sessionId: "created",
    });
  });

  it("does not launch when the project or working directory is unavailable", async () => {
    for (const missing of ["/project", "/working"] as const) {
      const f = setup();
      try {
        f.manager.resolveDirectory.mockImplementation(async (directory) => {
          if (directory === missing)
            throw Object.assign(new Error("Missing directory"), { code: "ENOENT" });
          return { directory };
        });
        const op = f.service.create({
          projectDirectory: "/project",
          workingDirectory: "/working",
          worktree: false,
          requestId: "missing-directory",
        });
        await flush();
        expect(await f.service.get(op.operationId)).toMatchObject({ status: "failed" });
        expect(f.manager.launch).not.toHaveBeenCalled();
      } finally {
        f.service.close();
      }
    }
  });

  it("resumes from the original working directory while retaining project association", async () => {
    for (const [index, projectDirectory] of ["/project", null].entries()) {
      const f = setup();
      try {
        const original = {
          ...f.session("original"),
          workingDirectory: "/working",
          projectDirectory,
        };
        f.set({ sessions: [original] });
        const op = f.service.create({
          resumeSessionId: original.id,
          requestId: `split-resume-${index}`,
        });
        await flush();
        expect(f.manager.resolveDirectory).toHaveBeenCalledWith("/working");
        expect(f.manager.launch).toHaveBeenCalledWith(
          expect.objectContaining({
            workingDirectory: "/working",
            projectDirectory,
            resumeNativeId: original.sourceId,
          }),
        );
        f.set({ sessions: [{ ...f.session("original", op.operationId), ...original }] });
        await f.service.poll();
        expect(await f.service.get(op.operationId)).toMatchObject({
          status: "succeeded",
          sessionId: "original",
        });
      } finally {
        f.service.close();
      }
    }
  });
});
