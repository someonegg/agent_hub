import { describe, expect, it, vi } from "vitest";

import type { SessionReader } from "../../src/server/application/session-reader.js";
import { SessionCatalogService } from "../../src/server/catalog/session-catalog-service.js";
import { createApiRouter } from "../../src/server/http/api-router.js";
import { SessionUpdatesService } from "../../src/server/updates/session-updates-service.js";
import { startHttpServer } from "../helpers/http-server.js";

const SESSION_ID = "abcdefghijklmnopqrstuvwxyzABCDEFGH123456789";

async function start() {
  const unavailable = async () => null;
  const repository: SessionReader = {
    list: vi.fn(),
    getSession: unavailable,
    messages: unavailable,
    readMessages: unavailable,
    getInteractionSession: unavailable,
    refresh: vi.fn(),
  };
  const interaction = {
    describe: vi.fn(),
    describeSnapshot: vi.fn(),
    handoffPaneBinding: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    sendKeys: vi.fn().mockResolvedValue(undefined),
    captureTerminal: vi
      .fn()
      .mockResolvedValue({ content: "screen", capturedAt: "now", truncated: false }),
  };

  const updates = new SessionUpdatesService(repository);
  const catalog = new SessionCatalogService(repository);
  const { base } = await startHttpServer(
    createApiRouter({ sessions: repository, catalog, updates, interaction }),
    () => {
      catalog.close();
      updates.close();
    },
  );
  return { base, interaction };
}

describe("interaction HTTP API", () => {
  it("accepts handoffPaneBinding with an empty object and rejects supplied commands", async () => {
    const { base, interaction } = await start();
    const post = (body: unknown) =>
      fetch(`${base}/api/v1/sessions/${SESSION_ID}/handoff-pane-binding`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({})).status).toBe(204);
    expect(interaction.handoffPaneBinding).toHaveBeenCalledWith(SESSION_ID);
    expect((await post({ command: "arbitrary" })).status).toBe(400);
    expect((await post([])).status).toBe(400);
    expect(interaction.handoffPaneBinding).toHaveBeenCalledTimes(1);
  });

  it("maps body and message validation failures without invoking interaction", async () => {
    const { base, interaction } = await start();
    const post = (operation: string, body: unknown) =>
      fetch(`${base}/api/v1/sessions/${SESSION_ID}/${operation}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const keys of [[], ["plan"]]) {
      const invalidKeys = await post("keys", { keys });
      expect(invalidKeys.status).toBe(400);
      expect(await invalidKeys.json()).toMatchObject({ error: { code: "invalid_json" } });
    }
    const invalidMessage = await post("messages", { message: " " });
    expect(invalidMessage.status).toBe(400);
    expect(await invalidMessage.json()).toMatchObject({ error: { code: "invalid_message" } });
    expect(interaction.sendKeys).not.toHaveBeenCalled();
    expect(interaction.sendMessage).not.toHaveBeenCalled();
  });

  it("requires WebSocket for terminal preview on GET and HEAD", async () => {
    const { base } = await start();
    for (const method of ["GET", "HEAD"] as const) {
      const response = await fetch(`${base}/api/v1/sessions/${SESSION_ID}/terminal-preview`, {
        method,
      });
      expect(response.status, method).toBe(426);
      expect(response.headers.get("upgrade"), method).toBe("websocket");
      expect(response.headers.get("cache-control"), method).toBe("private, no-store");
      if (method === "HEAD") expect(await response.text(), method).toBe("");
      else
        expect(await response.json(), method).toMatchObject({
          error: { code: "websocket_required" },
        });
    }
  });

  it("allows POST only on the declared interaction routes", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/v1/sessions`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${base}/api/v1/sessions/${SESSION_ID}`, { method: "POST" })).status).toBe(
      405,
    );
    expect(
      (await fetch(`${base}/api/v1/sessions/${SESSION_ID}/interrupt`, { method: "POST" })).status,
    ).toBe(405);
    expect((await fetch(`${base}/api/v1/unknown`, { method: "POST" })).status).toBe(405);
  });
});

it("exposes fresh terminal capture and validates idle input options", async () => {
  const { base, interaction } = await start();
  const root = `${base}/api/v1/sessions/${SESSION_ID}`;
  const terminal = await fetch(`${root}/terminal`);
  expect(terminal.status).toBe(200);
  expect(await terminal.json()).toEqual({ content: "screen", capturedAt: "now", truncated: false });
  expect(interaction.captureTerminal).toHaveBeenCalledWith(SESSION_ID);
  const invalidTerminalQuery = await fetch(`${root}/terminal?extra=1`);
  expect(invalidTerminalQuery.status).toBe(400);
  expect(await invalidTerminalQuery.json()).toMatchObject({ error: { code: "invalid_query" } });
  const post = (operation: string, body: unknown) =>
    fetch(`${root}/${operation}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const message = "first\r\nsecond 🌊";
  for (const requireIdle of [true, false]) {
    expect((await post("messages", { message, requireIdle })).status).toBe(204);
    expect(interaction.sendMessage).toHaveBeenLastCalledWith(
      SESSION_ID,
      message,
      requireIdle,
      true,
    );
    expect((await post("keys", { keys: ["enter"], requireIdle })).status).toBe(204);
    expect(interaction.sendKeys).toHaveBeenLastCalledWith(SESSION_ID, ["enter"], requireIdle);
  }
});
