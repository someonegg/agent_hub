import { describe, expect, it, vi } from "vitest";

import { createCodexSessionSource } from "../../src/server/adapters/codex/codex-session-source.js";
import { CatalogInteractionSessionReader } from "../../src/server/application/interaction-session-reader.js";
import { SessionReadService } from "../../src/server/application/session-read-service.js";
import { SessionCatalogService } from "../../src/server/catalog/session-catalog-service.js";
import { createApiRouter } from "../../src/server/http/api-router.js";
import { SessionInteractionService } from "../../src/server/interaction/interaction-service.js";
import { PaneBindingManager } from "../../src/server/interaction/pane-binding-manager.js";
import { TmuxInteractionService } from "../../src/server/interaction/tmux-service.js";
import { OperationService } from "../../src/server/management/operation-service.js";
import { SessionManagerRegistry } from "../../src/server/management/session-manager.js";
import { CatalogSnapshotStore } from "../../src/server/repository/catalog-snapshot-store.js";
import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import { MAX_INTERACTION_MESSAGE_BYTES } from "../../src/shared/interaction.js";
import { startHttpServer } from "../helpers/http-server.js";
import { createTempDirectory } from "../helpers/temp-directories.js";
import { createTestPreviewListener } from "../helpers/terminal-listener.js";

async function createFixture() {
  const agent = await createTempDirectory("management-http-");
  const source = await createCodexSessionSource(agent);
  const store = new CatalogSnapshotStore([source]);
  const bindings = new PaneBindingManager();
  const interaction = new SessionInteractionService(
    new CatalogInteractionSessionReader(store),
    new TmuxInteractionService(),
    {
      enabled: true,
      bindings,
      listener: createTestPreviewListener(),
    },
  );
  const sessions = new SessionReadService([source], {
    publishBindings: (events) => {
      for (const event of events) bindings.submit(event);
    },
    store,
    interaction,
    resolveDisplayTitle: (session) => source.displayTitleFor(session),
    agents: [{ nickname: "default", runtimeName: "Codex" }],
  });
  const manager = {
    isValidNativeId: vi.fn((_nativeId: string) => true),
    resolveDirectory: vi.fn(async (directory: string) => ({ directory })),
    launch: vi.fn(async () => ({
      socketPath: "/tmp/test",
      sessionName: "ahub-00000000-0000-0000-0000-000000000001",
    })),
    exitSteps: () => [{ steps: [{ keys: ["C-c"] as const, delayMs: 0 }], delayMs: 0 }],
    archive: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
  let now = 0;
  const operations = new OperationService(
    sessions,
    interaction,
    new SessionManagerRegistry("test").register("test", manager),
    { now: () => now, bindings },
  );
  const catalog = new SessionCatalogService(sessions);
  const updates = new SessionUpdatesService(sessions);
  const { base: origin } = await startHttpServer(
    createApiRouter({ sessions, catalog, interaction, operations, updates }),
    () => {
      catalog.close();
      updates.close();
      operations.close();
      interaction.close();
    },
  );
  const base = `${origin}/api/v1`;
  const post = (path: string, value: unknown, extra: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      ...extra,
    });
  return {
    agent,
    base,
    manager,
    operations,
    post,
    setNow: (value: number) => {
      now = value;
    },
  };
}

describe("management HTTP routes", () => {
  it("enforces JSON, size, origin, and boundary request validation", async () => {
    const { agent, manager, post } = await createFixture();
    const body = { projectDirectory: agent, worktree: false, requestId: "http-request-one" };
    const invalidBodies = [
      { body: "{}", contentType: "text/plain", status: 400, code: "invalid_json" },
      { body: "{", status: 400, code: "invalid_json" },
      { body: "[]", status: 400, code: "invalid_json" },
      {
        body: JSON.stringify({ ...body, extra: true }),
        status: 400,
        code: "invalid_json",
      },
      {
        body: JSON.stringify({ message: "x".repeat(MAX_INTERACTION_MESSAGE_BYTES * 8) }),
        status: 413,
        code: "body_too_large",
      },
    ];
    for (const path of ["/sessions", "/sessions/abcdefghijklmnopqrstuvwxyz/exit"]) {
      for (const value of invalidBodies) {
        const response = await post(
          path,
          {},
          {
            body: value.body,
            headers: { "Content-Type": value.contentType ?? "application/json" },
          },
        );
        expect(response.status, `${path}: ${value.body.slice(0, 50)}`).toBe(value.status);
        expect(await response.json()).toMatchObject({ error: { code: value.code } });
      }
    }
    for (const payload of [
      { projectDirectory: agent, requestId: "missing-worktree" },
      { ...body, permissionMode: "invalid" },
      { ...body, model: " " },
      { ...body, effort: "none" },
      { ...body, taskName: "a>b" },
      { ...body, workingDirectory: 123 },
      { resumeSessionId: "abcdefghijklmnopqrstuvwxyz", requestId: "r1", projectDirectory: agent },
      { resumeSessionId: "", requestId: "r2" },
    ]) {
      expect((await post("/sessions", payload)).status, JSON.stringify(payload)).toBe(400);
    }
    expect(
      (await post("/sessions/abcdefghijklmnopqrstuvwxyz/archive", { extra: true })).status,
    ).toBe(400);
    const crossOrigin = await post("/sessions", body, {
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    });
    expect(crossOrigin.status).toBe(403);
    await expect(crossOrigin.json()).resolves.toMatchObject({ error: { code: "forbidden" } });
    expect(manager.launch).not.toHaveBeenCalled();
  });

  it("routes create, resume, exit, archive, delete, deduplication, and operation lookup", async () => {
    const { agent, base, manager, operations, post, setNow } = await createFixture();
    const body = { projectDirectory: agent, worktree: false, requestId: "http-request-one" };

    const created = await post("/sessions", body);
    expect(created.status).toBe(202);
    const operation = await created.json();
    expect(operation).toMatchObject({ type: "create", status: "pending", sessionId: null });
    expect(await (await post("/sessions", body)).json()).toMatchObject({
      operationId: operation.operationId,
    });
    expect((await post("/sessions", { ...body, worktree: true })).status).toBe(409);

    expect((await fetch(`${base}/operations/${operation.operationId}`)).status).toBe(200);
    expect((await fetch(`${base}/operations/missing`)).status).toBe(404);
    expect(await (await fetch(`${base}/sessions`)).json()).toMatchObject({ sessions: [] });

    setNow(300_000);
    await operations.poll();
    expect(await (await post("/sessions", body)).json()).toMatchObject({
      operationId: operation.operationId,
      status: "unknown",
    });

    const split = await post("/sessions", {
      ...body,
      workingDirectory: "/other",
      model: " custom-model ",
      effort: "high",
      requestId: "http-split-directory",
    });
    expect(split.status).toBe(202);
    await vi.waitFor(() =>
      expect(manager.launch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          projectDirectory: agent,
          workingDirectory: "/other",
          model: "custom-model",
          effort: "high",
        }),
      ),
    );

    const resumeResponse = await post("/sessions", {
      resumeSessionId: "abcdefghijklmnopqrstuvwxyz",
      requestId: "resume-http-request",
      permissionMode: "default",
      model: " custom-model ",
      effort: "high",
    });
    expect(resumeResponse.status).toBe(202);
    expect(await resumeResponse.json()).toMatchObject({
      type: "create",
      mode: "resume",
      sessionId: "abcdefghijklmnopqrstuvwxyz",
    });

    const exitResponse = await post("/sessions/abcdefghijklmnopqrstuvwxyz/exit", {});
    expect(exitResponse.status).toBe(202);
    const exitOperation = await exitResponse.json();
    await vi.waitFor(async () => {
      expect(
        await (await fetch(`${base}/operations/${exitOperation.operationId}`)).json(),
      ).toMatchObject({ type: "exit", status: "failed", error: "Session not found" });
    });

    const id = "abcdefghijklmnopqrstuvwxyzABCDEFGH123456789";
    expect((await post(`/sessions/${id}/archive`, {})).status).toBe(202);
    expect((await post(`/sessions/${id}other`, {}, { method: "DELETE" })).status).toBe(202);
  });
});
