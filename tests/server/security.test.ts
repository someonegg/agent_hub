import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { TLSSocket } from "node:tls";

import { describe, expect, it } from "vitest";

import {
  applyFallbackBaseSecurityHeaders,
  applyResponsePolicy,
  resetTransientContentHeaders,
} from "../../src/server/http/security.js";

function createResponse(): ServerResponse {
  return new ServerResponse(createRequest());
}

function createRequest(host?: string, encrypted = false): IncomingMessage {
  const socket = new Socket();
  const request = new IncomingMessage(encrypted ? new TLSSocket(socket) : socket);
  if (host !== undefined) request.headers.host = host;
  return request;
}

describe("applyResponsePolicy", () => {
  it("applies app-document policy with dynamic ws/wss connect-src and no-store", () => {
    const http = createResponse();
    applyResponsePolicy(http, {
      kind: "app-document",
      request: createRequest("127.0.0.1:4173"),
    });
    expect(http.getHeader("content-security-policy")).toContain("default-src 'self'");
    expect(http.getHeader("content-security-policy")).toContain(
      "connect-src 'self' ws://127.0.0.1:4173",
    );
    expect(http.getHeader("cache-control")).toBe("private, no-store");
    expect(http.getHeader("x-content-type-options")).toBe("nosniff");
    expect(http.getHeader("referrer-policy")).toBe("no-referrer");
    expect(http.getHeader("x-frame-options")).toBe("DENY");

    const https = createResponse();
    applyResponsePolicy(https, {
      kind: "app-document",
      request: createRequest("hub.example.test", true),
    });
    expect(https.getHeader("content-security-policy")).toContain(
      "connect-src 'self' wss://hub.example.test",
    );

    const invalidHost = createResponse();
    applyResponsePolicy(invalidHost, {
      kind: "app-document",
      request: createRequest("bad host; script-src 'unsafe-inline'"),
    });
    expect(invalidHost.getHeader("content-security-policy")).not.toContain("connect-src");
  });

  it("applies static-asset policy without CSP for immutable and revalidated assets", () => {
    const immutable = createResponse();
    applyResponsePolicy(immutable, { kind: "static-asset", cache: "immutableAsset" });
    expect(immutable.getHeader("content-security-policy")).toBeUndefined();
    expect(immutable.getHeader("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(immutable.getHeader("x-content-type-options")).toBe("nosniff");

    const mutable = createResponse();
    applyResponsePolicy(mutable, { kind: "static-asset", cache: "noCache" });
    expect(mutable.getHeader("content-security-policy")).toBeUndefined();
    expect(mutable.getHeader("cache-control")).toBe("no-cache");
    expect(mutable.getHeader("x-frame-options")).toBe("DENY");
  });

  it("applies api and hosted-page policies without CSP and with private no-store", () => {
    for (const kind of ["api", "hosted-page"] as const) {
      const target = createResponse();
      target.setHeader("Content-Security-Policy", "default-src 'self'");
      applyResponsePolicy(target, { kind });
      expect(target.getHeader("content-security-policy")).toBeUndefined();
      expect(target.getHeader("cache-control")).toBe("private, no-store");
      expect(target.getHeader("x-content-type-options")).toBe("nosniff");
      expect(target.getHeader("referrer-policy")).toBe("no-referrer");
      expect(target.getHeader("x-frame-options")).toBe("DENY");
    }
  });

  it("applies binary policy with sandbox CSP and preview-aware cache control", () => {
    const preview = createResponse();
    applyResponsePolicy(preview, { kind: "binary", preview: true });
    expect(preview.getHeader("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(preview.getHeader("cache-control")).toBe("private, max-age=86400");
    expect(preview.getHeader("x-content-type-options")).toBe("nosniff");
    expect(preview.getHeader("x-frame-options")).toBe("DENY");

    const download = createResponse();
    applyResponsePolicy(download, { kind: "binary", preview: false });
    expect(download.getHeader("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(download.getHeader("cache-control")).toBe("private, no-store");

    const unsandboxed = createResponse();
    unsandboxed.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    applyResponsePolicy(unsandboxed, { kind: "binary", preview: true, sandbox: false });
    expect(unsandboxed.getHeader("content-security-policy")).toBeUndefined();
    expect(unsandboxed.getHeader("cache-control")).toBe("private, max-age=86400");
    expect(unsandboxed.getHeader("x-content-type-options")).toBe("nosniff");
    expect(unsandboxed.getHeader("x-frame-options")).toBe("DENY");
  });

  it("fills missing base security headers without overriding upstream policy headers", () => {
    const headers: Record<string, string | undefined> = {
      "content-security-policy": "default-src 'none'; sandbox",
      "X-Frame-Options": "SAMEORIGIN",
      "referrer-policy": undefined,
    };
    applyFallbackBaseSecurityHeaders(headers);
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(headers["x-frame-options"]).toBeUndefined();
    expect(headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
  });

  it("clears transient binary content headers before error fallback", () => {
    const target = createResponse();
    target.setHeader("Content-Disposition", 'attachment; filename="a.bin"');
    target.setHeader("Accept-Ranges", "bytes");
    target.setHeader("Content-Range", "bytes 0-10/20");
    target.setHeader("ETag", '"hosted-1"');
    resetTransientContentHeaders(target);
    expect(target.getHeader("content-disposition")).toBeUndefined();
    expect(target.getHeader("accept-ranges")).toBeUndefined();
    expect(target.getHeader("content-range")).toBeUndefined();
    expect(target.getHeader("etag")).toBeUndefined();
  });
});
