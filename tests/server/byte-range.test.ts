import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it, vi } from "vitest";

import {
  requestedByteRange,
  sendUnsatisfiableRange,
  setRangeHeaders,
} from "../../src/server/http/byte-range.js";

function fakeRequest(headers: IncomingMessage["headers"], method = "GET"): IncomingMessage {
  return { method, headers } as IncomingMessage;
}

describe("HTTP byte-range helpers", () => {
  it("parses valid ranges, ignores non-matching preconditions, and rejects unsatisfiable ranges", () => {
    const cases: Array<{
      label: string;
      method?: string;
      etag?: string | null;
      size?: number;
      headers: IncomingMessage["headers"];
      expected: ReturnType<typeof requestedByteRange>;
    }> = [
      {
        label: "bounded range",
        headers: { range: "bytes=2-5" },
        expected: { start: 2, end: 5 },
      },
      {
        label: "end clamped to size - 1",
        headers: { range: "bytes=4-999" },
        expected: { start: 4, end: 9 },
      },
      {
        label: "open-ended range",
        headers: { range: "bytes=7-" },
        expected: { start: 7, end: 9 },
      },
      {
        label: "suffix range",
        headers: { range: "bytes=-4" },
        expected: { start: 6, end: 9 },
      },
      {
        label: "suffix larger than file size",
        size: 4,
        headers: { range: "bytes=-20" },
        expected: { start: 0, end: 3 },
      },
      {
        label: "matching If-Range",
        headers: { range: "bytes=0-1", "if-range": ' "v1" ' },
        expected: { start: 0, end: 1 },
      },
      {
        label: "mismatched If-Range falls back to full response",
        headers: { range: "bytes=0-1", "if-range": '"stale"' },
        expected: null,
      },
      {
        label: "non-GET ignored",
        method: "HEAD",
        headers: { range: "bytes=0-1" },
        expected: null,
      },
      {
        label: "missing ETag ignored",
        etag: null,
        headers: { range: "bytes=0-1" },
        expected: null,
      },
      {
        label: "empty range spec ignored",
        headers: { range: "bytes=-" },
        expected: null,
      },
      {
        label: "multi-range ignored",
        headers: { range: "bytes=0-1, 2-3" },
        expected: null,
      },
      {
        label: "non-bytes unit ignored",
        headers: { range: "items=0-1" },
        expected: null,
      },
      {
        label: "empty file is unsatisfiable",
        size: 0,
        headers: { range: "bytes=0-0" },
        expected: "invalid",
      },
      {
        label: "zero suffix is unsatisfiable",
        headers: { range: "bytes=-0" },
        expected: "invalid",
      },
      {
        label: "start past end is unsatisfiable",
        headers: { range: "bytes=10-" },
        expected: "invalid",
      },
      {
        label: "end before start is unsatisfiable",
        headers: { range: "bytes=5-2" },
        expected: "invalid",
      },
    ];

    for (const { label, method, etag = '"v1"', size = 10, headers, expected } of cases) {
      expect(requestedByteRange(fakeRequest(headers, method), etag, size), label).toEqual(expected);
    }
  });

  it("writes 206, full-length, and 416 headers accurately", () => {
    const createResponse = () => {
      const headers = new Map<string, string | number>();
      const response = {
        statusCode: 200,
        setHeader(name: string, value: string | number) {
          headers.set(name.toLowerCase(), value);
        },
        removeHeader(name: string) {
          headers.delete(name.toLowerCase());
        },
        end: vi.fn(),
      };
      return { response: response as unknown as ServerResponse, headers, end: response.end };
    };

    const partial = createResponse();
    setRangeHeaders(partial.response, 10, { start: 2, end: 5 });
    expect(partial.response.statusCode).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(partial.headers.get("content-length")).toBe(4);

    const full = createResponse();
    setRangeHeaders(full.response, 10, null);
    expect(full.response.statusCode).toBe(200);
    expect(full.headers.has("content-range")).toBe(false);
    expect(full.headers.get("content-length")).toBe(10);

    const unsatisfiable = createResponse();
    unsatisfiable.response.setHeader("ETag", '"v1"');
    sendUnsatisfiableRange(unsatisfiable.response, 10);
    expect(unsatisfiable.response.statusCode).toBe(416);
    expect(unsatisfiable.headers.get("content-range")).toBe("bytes */10");
    expect(unsatisfiable.headers.get("content-length")).toBe(0);
    expect(unsatisfiable.headers.has("etag")).toBe(false);
    expect(unsatisfiable.end).toHaveBeenCalledTimes(1);
  });
});
