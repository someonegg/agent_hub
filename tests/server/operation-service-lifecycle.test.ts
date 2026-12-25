import { describe, expect, it, vi } from "vitest";

import {
  flush,
  setupOperationService as setup,
  target,
} from "../helpers/operation-service-fixture.js";

describe("archive and delete exit workflows", () => {
  it("rejects invalid native identities before exit or history changes", async () => {
    for (const type of ["archive", "delete"] as const) {
      const { service, manager, interaction, set, session } = setup();
      try {
        const record = session();
        set({ sessions: [record] });
        manager.isValidNativeId.mockReturnValue(false);
        interaction.resolveTarget.mockResolvedValue(target);
        interaction.inspectTarget.mockResolvedValue("alive");
        const op = service.manage(type, record.id);
        await flush();
        expect(manager.isValidNativeId).toHaveBeenCalledWith(record.sourceId);
        expect((await service.get(op.operationId))?.status).toBe("failed");
        expect(interaction.sendExitKeys).not.toHaveBeenCalled();
        expect(interaction.killTarget).not.toHaveBeenCalled();
        expect(manager[type]).not.toHaveBeenCalled();
      } finally {
        service.close();
      }
    }
  });

  it("revalidates the target, submits exit once, and waits for its disappearance before changing history", async () => {
    for (const type of ["archive", "delete"] as const) {
      const { service, manager, interaction, set, session } = setup();
      try {
        set({ sessions: [session()] });
        interaction.resolveTarget.mockResolvedValue(target);
        interaction.inspectTarget.mockResolvedValue("alive");
        const op = service.manage(type, "session");
        expect(service.manage(type, "session").operationId).toBe(op.operationId);
        await flush();
        expect(interaction.resolveTarget).toHaveBeenCalledWith("session");
        expect(interaction.sendExitKeys).toHaveBeenCalledExactlyOnceWith(
          target,
          "session",
          [{ keys: ["C-c"], delayMs: 0 }],
          expect.any(Function),
        );
        expect(manager[type]).not.toHaveBeenCalled();
        expect(await service.get(op.operationId)).toMatchObject({
          phase: "waiting_exit",
          status: "pending",
        });
        expect(interaction.setBusy).toHaveBeenLastCalledWith("session", true);
        interaction.inspectTarget.mockResolvedValue("exited");
        await Promise.all([service.poll(), service.poll(), service.get(op.operationId)]);
        expect(manager[type]).toHaveBeenCalledOnce();
        expect(await service.get(op.operationId)).toMatchObject({
          phase: type === "archive" ? "confirming_archive" : "confirming_delete",
          status: "pending",
        });
        set({ sessions: type === "archive" ? [{ ...session(), archived: true }] : [] });
        await service.poll();
        await flush();
        expect(await service.get(op.operationId)).toMatchObject({ status: "succeeded" });
        expect(interaction.sendExitKeys).toHaveBeenCalledOnce();
        expect(interaction.setBusy).toHaveBeenLastCalledWith("session", false);
      } finally {
        service.close();
      }
    }
  });

  it("never repeats the native operation after command timeout", async () => {
    for (const type of ["archive", "delete"] as const) {
      const { service, interaction, manager, set, session } = setup();
      try {
        set({ sessions: [session()] });
        manager[type].mockRejectedValue(
          Object.assign(new Error("native command error"), { killed: true }),
        );
        const op = service.manage(type, "session");
        await flush();
        expect(await service.get(op.operationId)).toMatchObject({
          status: "unknown",
          error: "native command error",
          phase: type === "archive" ? "archiving" : "deleting",
        });
        set({ sessions: type === "archive" ? [{ ...session(), archived: true }] : [] });
        await Promise.all([
          service.get(op.operationId),
          service.get(op.operationId),
          service.poll(),
        ]);
        expect((await service.get(op.operationId))?.status).toBe("unknown");
        expect(manager[type]).toHaveBeenCalledOnce();
        expect(interaction.sendExitKeys).not.toHaveBeenCalled();
      } finally {
        service.close();
      }
    }
  });
});

describe("management exit failures", () => {
  // Exit failure handling is shared; action-specific native calls remain covered above.
  it("ends tracking on exit timeout and permits a fresh request", async () => {
    const { service, manager, interaction, set, time, session } = setup();
    set({ sessions: [session()] });
    interaction.resolveTarget.mockResolvedValue(target);
    interaction.inspectTarget.mockResolvedValue("alive");
    const op = service.manage("archive", "session");
    await flush();
    time(31);
    await service.poll();
    await flush();
    expect(await service.get(op.operationId)).toMatchObject({
      status: "unknown",
      phase: "waiting_exit",
    });
    expect(interaction.setBusy).toHaveBeenLastCalledWith("session", false);
    expect(manager.archive).not.toHaveBeenCalled();
    interaction.inspectTarget.mockResolvedValue("exited");
    manager.archive.mockImplementation(async () => {
      set({ sessions: [{ ...session(), archived: true }] });
    });
    await Promise.all([service.get(op.operationId), service.get(op.operationId)]);
    expect(await service.get(op.operationId)).toMatchObject({ status: "unknown" });
    expect(manager.archive).not.toHaveBeenCalled();
    const retry = service.manage("archive", "session");
    await flush();
    expect(retry.operationId).not.toBe(op.operationId);
    expect(manager.archive).toHaveBeenCalledOnce();
  });

  it("does not resend exit when submission has an uncertain result", async () => {
    const { service, interaction, manager, set, session } = setup();
    set({ sessions: [session()] });
    interaction.resolveTarget.mockResolvedValue(target);
    interaction.sendExitKeys.mockRejectedValue(new Error("submission outcome unknown"));
    interaction.inspectTarget.mockResolvedValue("alive");
    const op = service.manage("archive", "session");
    await flush();
    expect(await service.get(op.operationId)).toMatchObject({ status: "unknown" });
    expect(manager.archive).not.toHaveBeenCalled();
    interaction.inspectTarget.mockResolvedValue("exited");
    await Promise.all([service.get(op.operationId), service.get(op.operationId)]);
    expect(manager.archive).not.toHaveBeenCalled();
    expect(interaction.sendExitKeys).toHaveBeenCalledOnce();
  });

  it("does not change history on query errors", async () => {
    const { service, interaction, manager, set, time, session } = setup();
    set({ sessions: [session()] });
    interaction.resolveTarget.mockResolvedValue(target);
    interaction.inspectTarget.mockRejectedValue(new Error("permission denied"));
    const op = service.manage("archive", "session");
    await flush();
    await service.poll();
    time(31);
    await service.poll();
    expect((await service.get(op.operationId))?.status).toBe("unknown");
    expect(manager.archive).not.toHaveBeenCalled();
    expect(interaction.sendExitKeys).not.toHaveBeenCalled();
    expect(interaction.killTarget).not.toHaveBeenCalled();
  });
});

it("rechecks actual deletion after timeout without repeating the native command", async () => {
  const { service, manager, set, time, session } = setup();
  set({ sessions: [{ ...session(), archived: true }] });
  const old = service.manage("delete", "session");
  await flush();
  time(31);
  await service.poll();
  expect(await service.get(old.operationId)).toMatchObject({ status: "unknown" });
  set({ sessions: [] });
  const fresh = service.manage("delete", "session");
  await flush();
  expect(await service.get(fresh.operationId)).toMatchObject({ status: "succeeded" });
  expect(manager.delete).toHaveBeenCalledOnce();
});

it("stops archive before exit on initial query timeout", async () => {
  const { service, interaction, manager, set, session } = setup();
  set({ sessions: [session()] });
  interaction.resolveTarget.mockRejectedValue(
    Object.assign(new Error("query error"), { code: "timeout" }),
  );
  const op = service.manage("archive", "session");
  await flush();
  expect(await service.get(op.operationId)).toMatchObject({
    status: "unknown",
  });
  expect(interaction.sendExitKeys).not.toHaveBeenCalled();
  expect(manager.archive).not.toHaveBeenCalled();
});

it("routes archive and delete by source and ignores other-source confirmations", async () => {
  for (const type of ["archive", "delete"] as const) {
    const { service, manager, registry, set, interaction, session } = setup();
    try {
      const other = {
        ...manager,
        archive: vi.fn(async () => undefined),
        delete: vi.fn(async () => undefined),
      };
      registry.register("other", other);
      const local = { ...session(), sourceId: "native-text", archived: type === "delete" };
      const remote = {
        ...local,
        id: "remote",
        origin: { ...local.origin, agent: "other" },
      };
      set({ sessions: [local, remote] });
      const op = service.manage(type, "remote");
      await flush();
      expect(other[type]).toHaveBeenCalledWith("native-text");
      expect(manager[type]).not.toHaveBeenCalled();
      expect(interaction.sendExitKeys).not.toHaveBeenCalled();
      set({ sessions: [{ ...local, archived: true }, remote] });
      await service.poll();
      expect((await service.get(op.operationId))?.status).toBe("pending");
      set({ sessions: type === "delete" ? [local] : [local, { ...remote, archived: true }] });
      await service.poll();
      expect((await service.get(op.operationId))?.status).toBe("succeeded");
    } finally {
      service.close();
    }
  }
});

it("never falls back to a default manager for an unregistered source", async () => {
  const { service, manager, interaction, set, session } = setup();
  const record = session();
  set({
    sessions: [{ ...record, origin: { ...record.origin, agent: "unregistered" } }],
  });
  const op = service.manage("archive", record.id);
  await flush();
  expect(await service.get(op.operationId)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("no management capability"),
  });
  expect(manager.archive).not.toHaveBeenCalled();
  expect(interaction.resolveTarget).not.toHaveBeenCalled();
});

describe("standalone exit operations", () => {
  it("exits archived sessions without archiving again and coalesces requests", async () => {
    const { service, interaction, manager, set, session } = setup();
    set({ sessions: [{ ...session(), archived: true }] });
    interaction.resolveTarget.mockResolvedValue(target);
    interaction.inspectTarget.mockResolvedValue("alive");
    const op = service.manage("exit", "session");
    expect(service.manage("exit", "session").operationId).toBe(op.operationId);
    expect(() => service.manage("archive", "session")).toThrow("Another management operation");
    expect(() => service.manage("delete", "session")).toThrow("Another management operation");
    await flush();
    expect(await service.get(op.operationId)).toMatchObject({ type: "exit", status: "pending" });
    expect(interaction.sendExitKeys).toHaveBeenCalledOnce();
    interaction.inspectTarget.mockResolvedValue("exited");
    await service.poll();
    expect(await service.get(op.operationId)).toMatchObject({
      type: "exit",
      status: "succeeded",
    });
    expect(manager.archive).not.toHaveBeenCalled();
    expect(manager.delete).not.toHaveBeenCalled();
    expect(interaction.setBusy).toHaveBeenLastCalledWith("session", false);
  });

  it("does not require a native UUID to exit an unbound session", async () => {
    const { service, set, manager, session } = setup();
    set({ sessions: [{ ...session(), sourceId: "native-session" }] });
    const op = service.manage("exit", "session");
    await flush();
    expect(await service.get(op.operationId)).toMatchObject({ status: "succeeded" });
    expect(manager.archive).not.toHaveBeenCalled();
  });

  it("stops queued effects when closed", async () => {
    const { service, interaction, set, session } = setup();
    set({ sessions: [session()] });
    interaction.resolveTarget.mockResolvedValue(target);
    interaction.inspectTarget.mockResolvedValue("alive");
    let execute!: () => void;
    interaction.sendExitKeys.mockImplementation(async (_target, _session, _keys, check) => {
      await new Promise<void>((resolve) => {
        execute = resolve;
      });
      check();
      return undefined;
    });
    const op = service.manage("exit", "session");
    await flush();
    service.close();
    execute();
    await flush();
    expect(await service.get(op.operationId)).toMatchObject({ status: "unknown" });
    expect(interaction.killTarget).not.toHaveBeenCalled();
  });
});

it("confirms forced pane shutdown before completing exit, archive, and delete", async () => {
  for (const type of ["exit", "archive", "delete"] as const) {
    const { service, manager, interaction, set, time, session } = setup(30_000);
    try {
      set({ sessions: [session()] });
      interaction.resolveTarget.mockResolvedValue(target);
      interaction.inspectTarget.mockResolvedValue("alive");
      manager.exitSteps = () => [
        { steps: [{ keys: ["C-c"] as const, delayMs: 0 }], delayMs: 0 },
        { steps: [{ keys: ["C-c"] as const, delayMs: 0 }], delayMs: 1_000 },
        { steps: [{ keys: ["C-c"] as const, delayMs: 0 }], delayMs: 1_000 },
      ];
      const op = service.manage(type, "session");
      await flush();
      time(1_000);
      await Promise.all([service.poll(), service.poll()]);
      time(2_000);
      await service.poll();
      time(5_000);
      await service.poll();
      expect(interaction.sendExitKeys.mock.calls.map((call) => call[2])).toEqual([
        [{ keys: ["C-c"], delayMs: 0 }],
        [{ keys: ["C-c"], delayMs: 0 }],
        [{ keys: ["C-c"], delayMs: 0 }],
        [{ keys: ["C-d"], delayMs: 0 }],
      ]);
      time(10_000);
      await Promise.all([service.poll(), service.poll()]);
      expect(interaction.killTarget).toHaveBeenCalledOnce();
      expect(manager.archive).not.toHaveBeenCalled();
      expect(await service.get(op.operationId)).toMatchObject({ status: "pending" });
      interaction.inspectTarget.mockResolvedValue("exited");
      await service.poll();
      if (type === "archive") {
        expect(manager.archive).toHaveBeenCalledOnce();
        set({ sessions: [{ ...session(), archived: true }] });
        await service.poll();
      } else if (type === "delete") {
        expect(manager.delete).toHaveBeenCalledOnce();
        expect(manager.archive).not.toHaveBeenCalled();
        set({ sessions: [] });
        await service.poll();
      } else expect(manager.archive).not.toHaveBeenCalled();
      expect(await service.get(op.operationId)).toMatchObject({ status: "succeeded" });
    } finally {
      service.close();
    }
  }
});

it("does not kill after binding refresh fails at the force deadline", async () => {
  const { service, interaction, reader, set, time, session } = setup(30_000);
  set({ sessions: [session()] });
  interaction.resolveTarget.mockResolvedValue(target);
  interaction.inspectTarget.mockResolvedValue("alive");
  const op = service.manage("exit", "session");
  await flush();
  time(1_000);
  await service.poll();
  time(6_000);
  reader.managementSnapshot.mockRejectedValue(new Error("binding read failed"));
  await service.poll();
  expect(await service.get(op.operationId)).toMatchObject({
    status: "unknown",
    error: "binding read failed",
  });
  expect(interaction.killTarget).not.toHaveBeenCalled();
});

describe("session upload cleanup", () => {
  function cleanup() {
    return {
      cleanup: vi.fn(async () => {}),
    };
  }
  it("succeeds before asynchronous cleanup completes and logs cleanup failure", async () => {
    const uploads = cleanup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let rejectCleanup!: (error: Error) => void;
    uploads.cleanup.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCleanup = reject;
        }),
    );
    const { service, manager, set, session } = setup(30000, uploads);
    set({ sessions: [{ ...session(), archived: true }] });
    const op = service.manage("delete", "session");
    await flush();
    expect(manager.delete).toHaveBeenCalledOnce();
    expect(uploads.cleanup).not.toHaveBeenCalled();
    set({ sessions: [] });
    await service.poll();
    expect(await service.get(op.operationId)).toMatchObject({ status: "succeeded", error: null });
    expect(uploads.cleanup).toHaveBeenCalledWith("session");
    rejectCleanup(new Error("disk failure"));
    await flush();
    expect(log).toHaveBeenCalledWith(
      "Session attachment cleanup failed",
      expect.objectContaining({ sessionId: "session", error: expect.any(Error) }),
    );
    expect(await service.get(op.operationId)).toMatchObject({ status: "succeeded", error: null });
    const repeated = service.manage("delete", "session");
    await flush();
    expect(await service.get(repeated.operationId)).toMatchObject({ status: "succeeded" });
    expect(manager.delete).toHaveBeenCalledOnce();
    expect(uploads.cleanup).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
  it("retains uploads after unconfirmed deletion timeout, native failure, archive, and exit", async () => {
    {
      const uploads = cleanup();
      const { service, manager, set, time, session } = setup(30000, uploads);
      try {
        set({ sessions: [{ ...session(), archived: true }] });
        const op = service.manage("delete", "session");
        await flush();
        expect(manager.delete).toHaveBeenCalledOnce();
        time(30001);
        await service.poll();
        expect(await service.get(op.operationId)).toMatchObject({ status: "unknown" });
        expect(uploads.cleanup).not.toHaveBeenCalled();
      } finally {
        service.close();
      }
    }

    {
      const uploads = cleanup();
      const { service, manager, set, session } = setup(30000, uploads);
      try {
        set({ sessions: [{ ...session(), archived: true }] });
        manager.delete.mockRejectedValueOnce(new Error("native failure"));
        const op = service.manage("delete", "session");
        await flush();
        expect(await service.get(op.operationId)).toMatchObject({ status: "failed" });
        service.manage("archive", "session");
        await flush();
        service.manage("exit", "session");
        await flush();
        expect(uploads.cleanup).not.toHaveBeenCalled();
      } finally {
        service.close();
      }
    }
  });
});

it("rejects unsupported archive before resolving a target or sending keys", async () => {
  const { service, manager, interaction, set, session } = setup();
  Reflect.deleteProperty(manager, "archive");
  set({ sessions: [session()] });
  await expect(service.assertSupported("archive", "session")).rejects.toMatchObject({
    status: 409,
    code: "operation_not_supported",
  });
  const operation = service.manage("archive", "session");
  await flush();
  expect(await service.get(operation.operationId)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("operation_not_supported"),
  });
  expect(interaction.resolveTarget).not.toHaveBeenCalled();
  expect(interaction.sendExitKeys).not.toHaveBeenCalled();
  expect(interaction.killTarget).not.toHaveBeenCalled();
});

it("retains history and uploads when delete exit encounters query, ownership, or timeout failures", async () => {
  for (const failure of ["query", "ownership", "timeout"] as const) {
    const uploads = { cleanup: vi.fn(async () => {}) };
    const { service, manager, interaction, set, time, session } = setup(30_000, uploads);
    try {
      set({ sessions: [session()] });
      interaction.resolveTarget.mockResolvedValue(target);
      interaction.inspectTarget.mockResolvedValue("alive");
      const op = service.manage("delete", "session");
      await flush();
      if (failure === "timeout") time(30_001);
      else
        interaction.inspectTarget.mockRejectedValue(
          new Error(failure === "ownership" ? "Target ownership changed" : "permission denied"),
        );
      await service.poll();
      expect(await service.get(op.operationId)).toMatchObject({ status: "unknown" });
      interaction.inspectTarget.mockResolvedValue("exited");
      await service.poll();
      expect(manager.delete).not.toHaveBeenCalled();
      expect(manager.archive).not.toHaveBeenCalled();
      expect(uploads.cleanup).not.toHaveBeenCalled();
    } finally {
      service.close();
    }
  }
});

it("gives delete and confirmation fresh budgets after a slow exit", async () => {
  const { service, manager, interaction, set, time, session } = setup(30_000);
  set({ sessions: [session()] });
  interaction.resolveTarget.mockResolvedValue(target);
  interaction.inspectTarget.mockResolvedValue("alive");
  let deleted!: () => void;
  manager.delete.mockImplementation(
    () =>
      new Promise<undefined>((resolve) => {
        deleted = () => resolve(undefined);
      }),
  );
  const op = service.manage("delete", "session");
  await flush();
  time(29_000);
  interaction.inspectTarget.mockResolvedValue("exited");
  const observation = service.poll();
  await flush();
  expect(manager.delete).toHaveBeenCalledOnce();
  expect(await service.get(op.operationId)).toMatchObject({ phase: "deleting" });
  time(50_000);
  deleted();
  await observation;
  expect(await service.get(op.operationId)).toMatchObject({ phase: "confirming_delete" });
  time(79_000);
  await service.poll();
  expect(await service.get(op.operationId)).toMatchObject({ status: "pending" });
  set({ sessions: [] });
  await service.poll();
  expect(await service.get(op.operationId)).toMatchObject({ status: "succeeded" });
});
