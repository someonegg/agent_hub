import { mkdir, writeFile } from "node:fs/promises";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { LOOPBACK_HOST } from "../../src/server/config.js";
import {
  isCompressibleContentType,
  MIN_COMPRESS_BYTES,
  negotiateEncoding,
} from "../../src/server/http/compression.js";
import { createServer, listenServer } from "../../src/server/http/create-server.js";
import { sendJson } from "../../src/server/http/router.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

function rawRequest(
  base: string,
  path: string,
  options: { method?: string; acceptEncoding?: string } = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  const url = new URL(path, base);
  const headers: Record<string, string> = {};
  if (options.acceptEncoding !== undefined) {
    headers["Accept-Encoding"] = options.acceptEncoding;
  }
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: options.method ?? "GET",
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("error", reject);
        response.once("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end();
  });
}

describe("HTTP response compression", () => {
  it("negotiates br and gzip strictly from Accept-Encoding weights", () => {
    const cases: Array<[string | string[] | undefined, "br" | "gzip" | null]> = [
      [undefined, null],
      ["", null],
      ["identity", null],
      ["deflate", null],
      ["gzip", "gzip"],
      ["br", "br"],
      ["gzip, deflate, br", "br"],
      ["GZIP, BR", "br"],
      [["gzip", "br"], "br"],
      ["br;q=0.5, gzip;q=0.9", "gzip"],
      ["br;q=0, gzip;q=1", "gzip"],
      ["br;q=0, gzip;q=0", null],
      ["*", "br"],
      ["*;q=0", null],
      ["br;q=0, *;q=0.5", "gzip"],
      ["gzip;q=invalid, br;q=0.5", "br"],
      ["gzip;q=1.5", null],
    ];
    for (const [header, expected] of cases) {
      expect(negotiateEncoding(header), String(header)).toBe(expected);
    }
  });

  it("classifies text and structured text MIME types as compressible", () => {
    const cases: Array<[string, boolean]> = [
      ["application/json; charset=utf-8", true],
      ["text/html; charset=utf-8", true],
      ["text/javascript; charset=utf-8", true],
      ["text/css; charset=utf-8", true],
      ["text/plain", true],
      ["application/javascript", true],
      ["application/xml", true],
      ["image/svg+xml", true],
      ["application/manifest+json; charset=utf-8", true],
      ["image/png", false],
      ["image/webp", false],
      ["font/woff2", false],
      ["application/pdf", false],
      ["application/octet-stream", false],
      ["video/mp4", false],
      ["", false],
    ];
    for (const [contentType, expected] of cases) {
      expect(isCompressibleContentType(contentType), contentType).toBe(expected);
    }
  });

  it("compresses large text and JSON responses according to Accept-Encoding while leaving small, binary, HEAD, and non-requesting clients uncompressed", async () => {
    const clientDirectory = await createTempDirectory("ahub-compress-");
    await mkdir(join(clientDirectory, "assets"));
    const largeJs = `export const payload = "${"agent-hub-js-".repeat(200)}";\n`;
    const smallJs = "export const small = 1;\n";
    const binaryPng = Buffer.alloc(MIN_COMPRESS_BYTES * 2, 0x89);
    const largeJsonPayload = {
      items: Array.from({ length: 80 }, (_, index) => ({
        id: `session-${index}`,
        title: `Repeated session title ${index}`,
      })),
    };
    const smallJsonPayload = { ok: true };

    await Promise.all([
      writeFile(join(clientDirectory, "assets", "large.js"), largeJs),
      writeFile(join(clientDirectory, "assets", "small.js"), smallJs),
      writeFile(join(clientDirectory, "assets", "image.png"), binaryPng),
    ]);

    const server = createServer(
      {
        host: LOOPBACK_HOST,
        port: 0,
        agents: [],
        clientDirectory,
        tls: { enabled: false },
        interactionEnabled: false,
      },
      (req, res) => {
        if (req.url === "/api/v1/not-modified") {
          res.setHeader("ETag", 'W/"json"');
          sendJson(res, 304, largeJsonPayload);
          return true;
        }
        if (req.url === "/api/v1/large") {
          sendJson(res, 200, largeJsonPayload, req.method === "HEAD");
          return true;
        }
        if (req.url === "/api/v1/small") {
          sendJson(res, 200, smallJsonPayload, req.method === "HEAD");
          return true;
        }
        return false;
      },
    );
    servers.push(server);
    await listenServer(server, 0, LOOPBACK_HOST);
    const base = `http://${LOOPBACK_HOST}:${(server.address() as AddressInfo).port}`;

    const unchanged = await rawRequest(base, "/api/v1/not-modified", { acceptEncoding: "gzip" });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.etag).toBe('W/"json"');
    expect(unchanged.headers.vary).toBe("Accept-Encoding");
    for (const header of ["content-type", "content-encoding", "content-length"])
      expect(unchanged.headers[header]).toBeUndefined();
    expect(unchanged.body.byteLength).toBe(0);

    // No Accept-Encoding (CLI behavior): always plain, with Vary on eligible responses.
    const plainJson = await rawRequest(base, "/api/v1/large");
    expect(plainJson.status).toBe(200);
    expect(plainJson.headers["content-encoding"]).toBeUndefined();
    expect(plainJson.headers.vary).toBe("Accept-Encoding");
    expect(JSON.parse(plainJson.body.toString("utf8"))).toEqual(largeJsonPayload);

    const compressionCases = [
      { acceptEncoding: "gzip", encoding: "gzip", decompress: gunzipSync },
      { acceptEncoding: "gzip, br", encoding: "br", decompress: brotliDecompressSync },
    ];

    for (const { acceptEncoding, encoding, decompress } of compressionCases) {
      const json = await rawRequest(base, "/api/v1/large", { acceptEncoding });
      expect(json.status).toBe(200);
      expect(json.headers["content-encoding"]).toBe(encoding);
      expect(json.headers.vary).toBe("Accept-Encoding");
      expect(Number(json.headers["content-length"])).toBe(json.body.byteLength);
      expect(json.body.byteLength).toBeLessThan(plainJson.body.byteLength);
      expect(JSON.parse(decompress(json.body).toString("utf8"))).toEqual(largeJsonPayload);

      const asset = await rawRequest(base, "/assets/large.js", { acceptEncoding });
      expect(asset.status).toBe(200);
      expect(asset.headers["content-encoding"]).toBe(encoding);
      expect(asset.headers.vary).toBe("Accept-Encoding");
      expect(asset.headers["content-length"]).toBeUndefined();
      expect(decompress(asset.body).toString("utf8")).toBe(largeJs);
    }

    // Small JSON stays uncompressed
    const smallJson = await rawRequest(base, "/api/v1/small", { acceptEncoding: "gzip, br" });
    expect(smallJson.status).toBe(200);
    expect(smallJson.headers["content-encoding"]).toBeUndefined();
    expect(smallJson.headers.vary).toBeUndefined();
    expect(JSON.parse(smallJson.body.toString("utf8"))).toEqual(smallJsonPayload);

    const headCases = [
      {
        path: "/api/v1/large",
        acceptEncoding: "gzip, br",
        contentEncoding: undefined,
        contentLength: undefined,
      },
      {
        path: "/api/v1/large",
        acceptEncoding: undefined,
        contentEncoding: undefined,
        contentLength: String(plainJson.body.byteLength),
      },
      {
        path: "/assets/large.js",
        acceptEncoding: "gzip, br",
        contentEncoding: "br",
        contentLength: undefined,
      },
      {
        path: "/assets/large.js",
        acceptEncoding: undefined,
        contentEncoding: undefined,
        contentLength: String(Buffer.byteLength(largeJs)),
      },
    ];
    for (const { path, acceptEncoding, contentEncoding, contentLength } of headCases) {
      const head = await rawRequest(base, path, { method: "HEAD", acceptEncoding });
      expect(head.status).toBe(200);
      expect(head.headers["content-encoding"]).toBe(contentEncoding);
      expect(head.headers["content-length"]).toBe(contentLength);
      expect(head.headers.vary).toBe("Accept-Encoding");
      expect(head.body.byteLength).toBe(0);
    }

    // Small static JS and binary PNG stay uncompressed
    const smallStatic = await rawRequest(base, "/assets/small.js", { acceptEncoding: "gzip, br" });
    expect(smallStatic.status).toBe(200);
    expect(smallStatic.headers["content-encoding"]).toBeUndefined();
    expect(smallStatic.headers.vary).toBeUndefined();
    expect(smallStatic.body.toString("utf8")).toBe(smallJs);

    const pngStatic = await rawRequest(base, "/assets/image.png", { acceptEncoding: "gzip, br" });
    expect(pngStatic.status).toBe(200);
    expect(pngStatic.headers["content-encoding"]).toBeUndefined();
    expect(pngStatic.headers.vary).toBeUndefined();
    expect(pngStatic.body).toEqual(binaryPng);
  });
});
