import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  detectAndReadFilePreview,
  detectFilePreview,
  inlinePreviewMimeType,
  isTextPreview,
  MAX_PREVIEW_BYTES,
  previewKindCandidate,
} from "../../src/server/file-preview.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

describe("file preview classification and reading", () => {
  it("classifies preview candidates and resolves inline MIME types across extensions and fallbacks", () => {
    const cases: Array<{
      filename: string;
      fallbackMime?: string;
      expectedKind: ReturnType<typeof previewKindCandidate>;
      expectedMime: string | null;
    }> = [
      { filename: "notes.md", expectedKind: "markdown", expectedMime: null },
      { filename: "README.MARKDOWN", expectedKind: "markdown", expectedMime: null },
      { filename: "data.json", expectedKind: "json", expectedMime: null },
      { filename: "output.log", expectedKind: "text", expectedMime: null },
      { filename: "config.yml", expectedKind: "text", expectedMime: null },
      { filename: "photo.PNG", expectedKind: "image", expectedMime: "image/png" },
      { filename: "photo.jpg", expectedKind: "image", expectedMime: "image/jpeg" },
      { filename: "photo.jpeg", expectedKind: "image", expectedMime: "image/jpeg" },
      { filename: "photo.gif", expectedKind: "image", expectedMime: "image/gif" },
      { filename: "photo.webp", expectedKind: "image", expectedMime: "image/webp" },
      { filename: "photo.avif", expectedKind: "image", expectedMime: "image/avif" },
      { filename: "photo.bmp", expectedKind: "image", expectedMime: "image/bmp" },
      { filename: "voice.mp3", expectedKind: "audio", expectedMime: "audio/mpeg" },
      { filename: "voice.weba", expectedKind: "audio", expectedMime: "audio/webm" },
      { filename: "movie.mp4", expectedKind: "video", expectedMime: "video/mp4" },
      { filename: "movie.webm", expectedKind: "video", expectedMime: "video/webm" },
      {
        filename: "clip.webm",
        fallbackMime: "audio/webm; codecs=opus",
        expectedKind: "audio",
        expectedMime: "audio/webm",
      },
      {
        filename: "photo",
        fallbackMime: "IMAGE/PNG; charset=binary",
        expectedKind: "image",
        expectedMime: "image/png",
      },
      { filename: "manual.pdf", expectedKind: "pdf", expectedMime: "application/pdf" },
      { filename: "vector.svg", expectedKind: null, expectedMime: null },
      { filename: "evil.html", expectedKind: null, expectedMime: null },
      { filename: "bundle.zip", expectedKind: null, expectedMime: null },
    ];

    for (const { filename, fallbackMime, expectedKind, expectedMime } of cases) {
      const kind = previewKindCandidate(filename, fallbackMime);
      expect(kind, filename).toBe(expectedKind);
      expect(inlinePreviewMimeType(filename, kind, fallbackMime), filename).toBe(expectedMime);
      expect(isTextPreview(kind), filename).toBe(
        expectedKind === "markdown" || expectedKind === "json" || expectedKind === "text",
      );
    }

    expect(inlinePreviewMimeType("photo.png", "pdf")).toBeNull();
  });

  it("reads valid UTF-8 text previews and rejects binary, invalid UTF-8, or oversized text files", async () => {
    const root = await createTempDirectory("ahub-file-preview-");
    const cases: Array<{
      name: string;
      filename: string;
      content: Buffer | string;
      sizeOverride?: number;
      expected: { preview: ReturnType<typeof previewKindCandidate>; content: string | null };
    }> = [
      {
        name: "markdown",
        filename: "notes.md",
        content: "# Hello\n\nWorld\n",
        expected: { preview: "markdown", content: "# Hello\n\nWorld\n" },
      },
      {
        name: "json with UTF-8 BOM",
        filename: "data.json",
        content: '\uFEFF{"ok":true}',
        expected: { preview: "json", content: '{"ok":true}' },
      },
      {
        name: "text with NUL byte",
        filename: "fake.txt",
        content: Buffer.from([0x61, 0x00, 0x62]),
        expected: { preview: null, content: null },
      },
      {
        name: "invalid UTF-8 markdown",
        filename: "bad.md",
        content: Buffer.from([0xff, 0xfe, 0xfd]),
        expected: { preview: null, content: null },
      },
      {
        name: "oversized text",
        filename: "large.txt",
        content: "ok",
        sizeOverride: MAX_PREVIEW_BYTES + 1,
        expected: { preview: null, content: null },
      },
      {
        name: "large media bypasses text size cap",
        filename: "demo.mp4",
        content: Buffer.from([0x00, 0x01]),
        sizeOverride: MAX_PREVIEW_BYTES + 16,
        expected: { preview: "video", content: null },
      },
      {
        name: "unsupported archive",
        filename: "bundle.zip",
        content: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        expected: { preview: null, content: null },
      },
    ];

    for (const { name, filename, content, sizeOverride, expected } of cases) {
      const path = join(root, `${name.replaceAll(/\s+/g, "-")}-${filename}`);
      await writeFile(path, content);
      const size = sizeOverride ?? Buffer.byteLength(content);
      expect(await detectAndReadFilePreview(path, filename, size), name).toEqual(expected);
      expect(await detectFilePreview(path, filename, size), name).toBe(expected.preview);
    }
  });
});
