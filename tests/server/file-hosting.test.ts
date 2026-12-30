import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { inlinePreviewMimeType, MAX_PREVIEW_BYTES } from "../../src/server/file-preview.js";
import { FileStore } from "../../src/server/hosting/file-store.js";
import { createServer, listenServer } from "../../src/server/http/create-server.js";
import { createNodeProxy } from "../../src/server/http/node-proxy.js";
import { cleanupAfterEach } from "../helpers/cleanup.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

async function fixture() {
  const root = await createTempDirectory("hub-files-");
  const hosting = join(root, "hosting");
  return { root, hosting, store: new FileStore(hosting) };
}

async function startTestServer(
  config: Parameters<typeof createServer>[0],
  ...rest: Parameters<typeof createServer> extends [unknown, ...infer Rest] ? Rest : never
) {
  const server = createServer(config, ...rest);
  await listenServer(server, 0, "127.0.0.1");
  cleanupAfterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return `http://127.0.0.1:${address.port}`;
}

it("classifies files at publish time and persists preview decision in metadata", async () => {
  const { root, hosting, store } = await fixture();

  const md = join(root, "notes.md");
  await writeFile(md, "# Hello\n\nWorld\n");
  const mdEntry = await store.publish(md, { title: "Notes" });
  expect(mdEntry).toMatchObject({
    filename: "notes.md",
    title: "Notes",
    preview: "markdown",
    url: `/files/${mdEntry.id}/view`,
    downloadUrl: `/files/${mdEntry.id}`,
  });

  const json = join(root, "data.json");
  await writeFile(json, '\uFEFF{"ok":true}');
  const jsonEntry = await store.publish(json);
  expect(jsonEntry).toMatchObject({
    filename: "data.json",
    preview: "json",
    url: `/files/${jsonEntry.id}/view`,
  });

  expect((await store.getPreview(jsonEntry.id))?.content).toBe('{"ok":true}');

  const txt = join(root, "output.log");
  await writeFile(txt, "line 1\nline 2\n");
  const txtEntry = await store.publish(txt);
  expect(txtEntry.preview).toBe("text");

  const zip = join(root, "bundle.zip");
  await writeFile(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]));
  const zipEntry = await store.publish(zip);
  expect(zipEntry).toMatchObject({
    filename: "bundle.zip",
    preview: null,
    url: `/files/${zipEntry.id}/view`,
    downloadUrl: `/files/${zipEntry.id}`,
  });

  const mp4 = join(root, "demo.mp4");
  await writeFile(mp4, Buffer.alloc(MAX_PREVIEW_BYTES + 16, 0x22));
  expect((await store.publish(mp4)).preview).toBe("video");

  for (const [filename, kind, mime] of [
    ["voice.weba", "audio", "audio/webm"],
    ["movie.webm", "video", "video/webm"],
  ] as const) {
    const path = join(root, filename);
    await writeFile(path, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    const file = await store.publish(path);
    expect(file.preview).toBe(kind);
    expect(inlinePreviewMimeType(file.filename, file.preview)).toBe(mime);
  }

  const mp3 = join(root, "voice.mp3");
  await writeFile(mp3, Buffer.from([0x49, 0x44, 0x33, 0x04]));
  expect((await store.publish(mp3)).preview).toBe("audio");

  const html = join(root, "evil.html");
  await writeFile(html, "<script>alert(1)</script>");
  const htmlEntry = await store.publish(html);
  expect(htmlEntry.preview).toBeNull();

  const imagePath = join(root, "photo.png");
  await writeFile(imagePath, Buffer.alloc(MAX_PREVIEW_BYTES + 1));
  for (const [extension, mime] of [
    ["PNG", "image/png"],
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["gif", "image/gif"],
    ["webp", "image/webp"],
    ["avif", "image/avif"],
    ["bmp", "image/bmp"],
    ["svg", null],
    ["html", null],
  ] as const) {
    const entry = await store.publish(imagePath, { filename: `photo.${extension}` });
    const preview = mime ? "image" : null;
    expect(await store.getPreview(entry.id)).toMatchObject({ preview, content: null });
    expect(inlinePreviewMimeType(entry.filename, preview)).toBe(mime);
  }

  const binaryTxt = join(root, "fake.txt");
  await writeFile(binaryTxt, Buffer.from([0x61, 0x00, 0x62]));
  expect((await store.publish(binaryTxt)).preview).toBeNull();

  const invalidUtf8 = join(root, "bad.md");
  await writeFile(invalidUtf8, Buffer.from([0xff, 0xfe, 0xfd]));
  expect((await store.publish(invalidUtf8)).preview).toBeNull();

  const largeTxt = join(root, "large.txt");
  await writeFile(largeTxt, "a".repeat(MAX_PREVIEW_BYTES + 1));
  expect((await store.publish(largeTxt)).preview).toBeNull();

  const renamed = await store.publish(txt, { filename: "custom.md", title: "Custom" });
  expect(renamed).toMatchObject({
    filename: "custom.md",
    title: "Custom",
    preview: "markdown",
    url: `/files/${renamed.id}/view`,
  });

  // Verify persisted metadata on disk matches returned classification.
  const persisted = JSON.parse(
    await readFile(join(hosting, "files", mdEntry.id, "metadata.json"), "utf8"),
  );
  expect(persisted.preview).toBe("markdown");
  expect(persisted.url).toBe(`/files/${mdEntry.id}/view`);
});

it("rejects directories, storage overlap, invalid filenames, and handles damaged entries and idempotent delete", async () => {
  const { root, hosting, store } = await fixture();
  await expect(store.publish(root)).rejects.toThrow("File source must be a regular file");
  const source = join(root, "sample.bin");
  await writeFile(source, "payload");
  await expect(store.publish(source, { filename: "../escape.bin" })).rejects.toThrow(
    "Filename must be a valid single filename",
  );
  await expect(store.publish(source, { filename: "a/b.bin" })).rejects.toThrow(
    "Filename must be a valid single filename",
  );

  const published = await store.publish(source);
  const insideHosting = join(hosting, "files", published.id, "content");
  await expect(store.publish(insideHosting)).rejects.toThrow(
    "Source must not overlap hosting storage",
  );

  const damaged = await store.publish(source);
  await writeFile(join(hosting, "files", damaged.id, "metadata.json"), "{broken");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await store.list()).toEqual([published]);
  expect(await store.getDownload(damaged.id)).toBeNull();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("Skipping damaged file entry"));

  await rm(source);
  expect(await store.getDownload(published.id)).not.toBeNull();
  await store.delete(published.id);
  await store.delete(published.id);
  expect(await store.getDownload(published.id)).toBeNull();
  await expect(store.delete("../invalid")).rejects.toThrow(/UUID/);
});

it("serves forced downloads with sandbox headers and preview pages for all published files", async () => {
  const { root, hosting, store } = await fixture();
  const client = join(root, "client");
  await mkdir(client);
  await writeFile(join(client, "index.html"), "<!doctype html><title>Hub</title>");

  const zipPath = join(root, "报告 2026.zip");
  const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x99]);
  await writeFile(zipPath, zipBytes);
  const zipEntry = await store.publish(zipPath);

  const mdPath = join(root, "summary.md");
  await writeFile(mdPath, "# Summary\n\nAll good.\n");
  const mdEntry = await store.publish(mdPath, { title: "Summary" });

  // Hosting disabled returns 404 for all file routes.
  const disabledOrigin = await startTestServer({
    agents: [],
    host: "127.0.0.1",
    port: 0,
    clientDirectory: client,
    tls: { enabled: false },
    interactionEnabled: false,
  });
  for (const path of [
    zipEntry.url,
    mdEntry.url,
    mdEntry.downloadUrl,
    `/api/v1/files/${mdEntry.id}`,
  ])
    expect((await fetch(disabledOrigin + path)).status).toBe(404);

  const origin = await startTestServer({
    agents: [],
    host: "127.0.0.1",
    port: 0,
    clientDirectory: client,
    tls: { enabled: false },
    interactionEnabled: false,
    hostingDirectory: hosting,
  });

  // Binary download route.
  const downloadRes = await fetch(origin + zipEntry.downloadUrl);
  expect(downloadRes.status).toBe(200);
  expect(downloadRes.headers.get("content-type")).toBe("application/octet-stream");
  expect(downloadRes.headers.get("content-disposition")).toContain("attachment;");
  expect(downloadRes.headers.get("content-disposition")).toContain(
    `filename*=UTF-8''${encodeURIComponent("报告 2026.zip")}`,
  );
  expect(downloadRes.headers.get("x-content-type-options")).toBe("nosniff");
  expect(downloadRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(downloadRes.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await downloadRes.arrayBuffer())).toEqual(zipBytes);

  // HEAD on download route.
  const headDownload = await fetch(origin + zipEntry.downloadUrl, { method: "HEAD" });
  expect(headDownload.status).toBe(200);
  expect(headDownload.headers.get("content-length")).toBe(String(zipBytes.byteLength));
  expect(await headDownload.text()).toBe("");

  // Binary file serves the fallback preview page and metadata without reading file content.
  const zipView = await fetch(origin + zipEntry.url);
  expect(zipView.status).toBe(200);
  expect(zipView.headers.get("cache-control")).toBe("private, no-store");
  expect(await zipView.text()).toContain("<title>Hub</title>");

  const zipApi = await fetch(origin + `/api/v1/files/${zipEntry.id}`);
  expect(zipApi.status).toBe(200);
  expect(await zipApi.json()).toMatchObject({
    id: zipEntry.id,
    filename: "报告 2026.zip",
    preview: null,
    url: `/files/${zipEntry.id}/view`,
    downloadUrl: `/files/${zipEntry.id}`,
    content: null,
  });

  // Missing file serves the SPA preview page (200) while the preview API returns 404.
  const missingId = "00000000-0000-4000-8000-000000000000";
  expect((await fetch(origin + `/files/${missingId}/view`)).status).toBe(200);
  expect((await fetch(origin + `/api/v1/files/${missingId}`)).status).toBe(404);

  // Short markdown file has both preview page, preview API, and forced download URL.
  const viewRes = await fetch(origin + mdEntry.url);
  expect(viewRes.status).toBe(200);
  const viewCsp = viewRes.headers.get("content-security-policy");
  expect(viewCsp).toContain("default-src 'self'");
  expect(viewCsp).toContain("frame-ancestors 'none'");
  expect(viewRes.headers.get("cache-control")).toBe("private, no-store");
  expect(await viewRes.text()).toContain("<title>Hub</title>");

  const apiRes = await fetch(origin + `/api/v1/files/${mdEntry.id}`);
  expect(apiRes.status).toBe(200);
  expect(await apiRes.json()).toMatchObject({
    id: mdEntry.id,
    filename: "summary.md",
    title: "Summary",
    preview: "markdown",
    content: "# Summary\n\nAll good.\n",
  });

  const mdDownload = await fetch(origin + mdEntry.downloadUrl);
  expect(mdDownload.status).toBe(200);
  expect(mdDownload.headers.get("content-type")).toBe("application/octet-stream");
  expect(mdDownload.headers.get("content-disposition")).toContain("attachment;");
  expect(await mdDownload.text()).toBe("# Summary\n\nAll good.\n");

  const zipInline = await fetch(origin + zipEntry.downloadUrl + "?inline=1", {
    headers: { Range: "bytes=0-3" },
  });
  expect(zipInline.status).toBe(200);
  expect(zipInline.headers.get("content-type")).toBe("application/octet-stream");
  expect(zipInline.headers.get("content-disposition")).toContain("attachment;");
  expect(zipInline.headers.get("accept-ranges")).toBeNull();
  expect(zipInline.headers.get("content-range")).toBeNull();

  const imagePath = join(root, "photo.PNG");
  await writeFile(imagePath, Buffer.alloc(16));
  const image = await store.publish(imagePath);
  const imageApi = await fetch(origin + `/api/v1/files/${image.id}`);
  expect(await imageApi.json()).toMatchObject({ preview: "image", content: null });

  const imageDownloadUrl = origin + image.downloadUrl;
  const imageInline = await fetch(imageDownloadUrl + "?inline=1", { method: "HEAD" });
  expect(imageInline.headers.get("etag")).toBe(`"hosted-${image.id}"`);
  expect(imageInline.headers.get("content-type")).toBe("image/png");
  expect(imageInline.headers.get("content-disposition")).toContain("inline;");
  const imageDownload = await fetch(imageDownloadUrl, { method: "HEAD" });
  expect(imageDownload.headers.get("content-disposition")).toContain("attachment;");

  const svg = await store.publish(imagePath, { filename: "image.svg" });
  const svgInline = await fetch(origin + svg.downloadUrl + "?inline=1", { method: "HEAD" });
  expect(svgInline.headers.get("content-type")).toBe("application/octet-stream");
  expect(svgInline.headers.get("content-disposition")).toContain("attachment;");

  await writeFile(
    join(hosting, "files", image.id, "metadata.json"),
    JSON.stringify({ ...image, preview: null }),
  );
  const legacyApi = await fetch(origin + `/api/v1/files/${image.id}`);
  expect(await legacyApi.json()).toMatchObject({ preview: null, content: null });
  const legacyInline = await fetch(imageDownloadUrl + "?inline=1", { method: "HEAD" });
  expect(legacyInline.headers.get("content-disposition")).toContain("attachment;");

  const videoPath = join(root, "clip.mp4");
  const videoBytes = Buffer.from("0123456789abcdef");
  await writeFile(videoPath, videoBytes);
  const videoEntry = await store.publish(videoPath);
  const videoInlineUrl = origin + videoEntry.downloadUrl + "?inline=1";

  const videoApi = await fetch(origin + `/api/v1/files/${videoEntry.id}`);
  expect(videoApi.status).toBe(200);
  expect(await videoApi.json()).toMatchObject({
    id: videoEntry.id,
    preview: "video",
    content: null,
  });

  const videoDownload = await fetch(origin + videoEntry.downloadUrl);
  expect(videoDownload.status).toBe(200);
  expect(videoDownload.headers.get("content-type")).toBe("application/octet-stream");
  expect(videoDownload.headers.get("content-disposition")).toContain("attachment;");
  expect(videoDownload.headers.get("cache-control")).toBe("private, no-store");

  expect(videoDownload.headers.get("etag")).toBeNull();

  const videoETag = `"hosted-${videoEntry.id}"`;
  const videoInline = await fetch(videoInlineUrl);
  expect(videoInline.headers.get("etag")).toBe(videoETag);
  expect(videoInline.status).toBe(200);
  expect(videoInline.headers.get("content-type")).toBe("video/mp4");
  expect(videoInline.headers.get("content-disposition")).toContain("inline;");
  expect(videoInline.headers.get("accept-ranges")).toBe("bytes");
  expect(videoInline.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(videoInline.headers.get("cache-control")).toBe("private, max-age=86400");
  expect(Buffer.from(await videoInline.arrayBuffer())).toEqual(videoBytes);

  const fileHead = await fetch(origin + `/api/v1/files/${videoEntry.id}`, { method: "HEAD" });
  expect(fileHead.status).toBe(200);
  expect(fileHead.headers.get("content-security-policy")).toBeNull();
  expect(fileHead.headers.get("cache-control")).toBe("private, no-store");

  for (const { range, contentRange, body } of [
    { range: "bytes=2-5", contentRange: "bytes 2-5/16", body: "2345" },
    { range: "BYTES=2-5", contentRange: "bytes 2-5/16", body: "2345" },
    { range: "bytes=12-", contentRange: "bytes 12-15/16", body: "cdef" },
    { range: "bytes=-4", contentRange: "bytes 12-15/16", body: "cdef" },
  ]) {
    const partial = await fetch(videoInlineUrl, { headers: { Range: range } });
    expect(partial.status, range).toBe(206);
    expect(partial.headers.get("etag"), range).toBe(videoETag);
    expect(partial.headers.get("content-range"), range).toBe(contentRange);
    expect(partial.headers.get("content-length"), range).toBe(String(body.length));
    expect(await partial.text(), range).toBe(body);
  }

  const headRange = await fetch(videoInlineUrl, {
    method: "HEAD",
    headers: { Range: "bytes=0-3" },
  });
  expect(headRange.status).toBe(200);
  expect(headRange.headers.get("etag")).toBe(videoETag);
  expect(headRange.headers.get("accept-ranges")).toBe("bytes");
  expect(headRange.headers.get("content-range")).toBeNull();
  expect(headRange.headers.get("content-length")).toBe("16");
  expect(await headRange.text()).toBe("");

  for (const [method, condition] of [
    ["GET", `"other", W/${videoETag}`],
    ["HEAD", "*"],
  ]) {
    const conditional = await fetch(videoInlineUrl, {
      method,
      headers: { "If-None-Match": condition, Range: "bytes=999-" },
    });
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("etag")).toBe(videoETag);
    expect(conditional.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(conditional.headers.get("content-range")).toBeNull();
    expect(await conditional.text()).toBe("");
  }

  for (const ifRange of [videoETag, '"other"', `W/${videoETag}`, "Wed, 21 Oct 2015 07:28:00 GMT"]) {
    const response = await fetch(videoInlineUrl, {
      headers: { Range: "bytes=0-3", "If-Range": ifRange },
    });
    const matches = ifRange === videoETag;
    expect(response.status, ifRange).toBe(matches ? 206 : 200);
    expect(response.headers.get("etag"), ifRange).toBe(videoETag);
    expect(response.headers.get("content-range"), ifRange).toBe(matches ? "bytes 0-3/16" : null);
    expect(await response.text(), ifRange).toBe(matches ? "0123" : videoBytes.toString());
  }

  for (const { ifMatch, ifNoneMatch, status, body } of [
    { ifMatch: '"old"', status: 412, body: "" },
    { ifMatch: `W/${videoETag}`, ifNoneMatch: videoETag, status: 412, body: "" },
    { ifMatch: `"old", ${videoETag}`, status: 206, body: "0123" },
    { ifMatch: "*", ifNoneMatch: videoETag, status: 304, body: "" },
  ]) {
    const headers = new Headers({ "If-Match": ifMatch, Range: "bytes=0-3" });
    if (ifNoneMatch) headers.set("If-None-Match", ifNoneMatch);
    const response = await fetch(videoInlineUrl, { headers });
    expect(response.status, ifMatch).toBe(status);
    expect(await response.text(), ifMatch).toBe(body);
  }

  const invalidRange = await fetch(videoInlineUrl, {
    headers: { Range: "bytes=999-", "If-Range": videoETag },
  });
  expect(invalidRange.status).toBe(416);
  expect(invalidRange.headers.get("content-security-policy")).toBeNull();
  expect(invalidRange.headers.get("cache-control")).toBe("private, no-store");
  expect(invalidRange.headers.get("x-content-type-options")).toBe("nosniff");
  expect(invalidRange.headers.get("etag")).toBeNull();
  expect(invalidRange.headers.get("content-range")).toBe("bytes */16");
  expect(invalidRange.headers.get("content-type")).toBeNull();
  expect(invalidRange.headers.get("content-disposition")).toBeNull();

  const pdfPath = join(root, "manual.pdf");
  const pdfBytes = Buffer.from("%PDF-1.7\n1 0 obj\nendobj\n");
  await writeFile(pdfPath, pdfBytes);
  const pdfEntry = await store.publish(pdfPath);
  expect(pdfEntry.preview).toBe("pdf");

  const page = await fetch(origin + pdfEntry.url);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<title>Hub</title>");

  const api = await fetch(origin + `/api/v1/files/${pdfEntry.id}`);
  expect(api.status).toBe(200);
  expect(await api.json()).toMatchObject({ preview: "pdf", content: null });

  const pdfDownload = await fetch(origin + pdfEntry.downloadUrl);
  expect(pdfDownload.status).toBe(200);
  expect(pdfDownload.headers.get("content-type")).toBe("application/octet-stream");
  expect(pdfDownload.headers.get("content-disposition")).toContain("attachment;");
  expect(pdfDownload.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(pdfDownload.headers.get("cache-control")).toBe("private, no-store");
  expect(pdfDownload.headers.get("accept-ranges")).toBeNull();
  expect(Buffer.from(await pdfDownload.arrayBuffer())).toEqual(pdfBytes);

  const pdfInline = await fetch(origin + pdfEntry.downloadUrl + "?inline=1");
  expect(pdfInline.status).toBe(200);
  expect(pdfInline.headers.get("content-type")).toBe("application/pdf");
  expect(pdfInline.headers.get("content-disposition")).toContain("inline;");
  expect(pdfInline.headers.get("accept-ranges")).toBe("bytes");
  expect(pdfInline.headers.get("content-security-policy")).toBeNull();
  expect(pdfInline.headers.get("x-content-type-options")).toBe("nosniff");
  expect(pdfInline.headers.get("x-frame-options")).toBe("DENY");
  expect(pdfInline.headers.get("cache-control")).toBe("private, max-age=86400");
  expect(Buffer.from(await pdfInline.arrayBuffer())).toEqual(pdfBytes);

  const pdfPartial = await fetch(origin + pdfEntry.downloadUrl + "?inline=1", {
    headers: { Range: "bytes=0-4" },
  });
  expect(pdfPartial.status).toBe(206);
  expect(pdfPartial.headers.get("etag")).toBe(`"hosted-${pdfEntry.id}"`);
  expect(pdfPartial.headers.get("content-type")).toBe("application/pdf");
  expect(pdfPartial.headers.get("content-range")).toBe(`bytes 0-4/${pdfBytes.byteLength}`);
  expect(await pdfPartial.text()).toBe("%PDF-");
});

it("proxies file downloads and serves preview pages across Hub and Node", async () => {
  const { root, hosting, store } = await fixture();
  const client = join(root, "client");
  await mkdir(client);
  await writeFile(join(client, "index.html"), "<!doctype html><head></head><body>Hub</body>");

  const zipPath = join(root, "pkg.zip");
  await writeFile(zipPath, "PKZIP");
  const zipEntry = await store.publish(zipPath);

  const mdPath = join(root, "doc.md");
  await writeFile(mdPath, "# Doc");
  const mdEntry = await store.publish(mdPath);

  const audioPath = join(root, "clip.mp3");
  await writeFile(audioPath, "AUDIO0123456789");
  const audioEntry = await store.publish(audioPath);

  const nodeOrigin = await startTestServer({
    agents: [],
    host: "127.0.0.1",
    port: 0,
    clientDirectory: client,
    tls: { enabled: false },
    interactionEnabled: false,
    hostingDirectory: hosting,
    mode: { kind: "node" },
  });

  for (const path of [
    "/",
    "/index.html",
    "/app",
    "/app/",
    "/app/nodes/n1/",
    "/uploads/abcdefghijklmnopqrstuvwx",
    "/nodes/n1/uploads/abcdefghijklmnopqrstuvwx",
  ]) {
    expect((await fetch(nodeOrigin + path, { redirect: "manual" })).status).toBe(404);
  }

  const hubMode = { kind: "hub" as const, nodes: [{ id: "n1", url: new URL(nodeOrigin) }] };
  const proxy = createNodeProxy(hubMode);
  cleanupAfterEach(() => proxy.close());
  const hubOrigin = await startTestServer(
    {
      agents: [],
      host: "127.0.0.1",
      port: 0,
      clientDirectory: client,
      tls: { enabled: false },
      interactionEnabled: false,
      mode: hubMode,
    },
    proxy.route,
    () => {},
    proxy,
  );

  // Proxied forced download preserves sandbox CSP and attachment header.
  const download = await fetch(`${hubOrigin}/nodes/n1${zipEntry.downloadUrl}`);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(download.headers.get("content-disposition")).toContain("attachment;");
  expect(download.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(await download.text()).toBe("PKZIP");

  // Proxied preview page returns Hub SPA with multi-node meta for all files (including missing).
  const view = await fetch(`${hubOrigin}/nodes/n1${mdEntry.url}`);
  expect(view.status).toBe(200);
  expect(await view.text()).toContain('<meta name="ahub-multi-node">');
  const zipView = await fetch(`${hubOrigin}/nodes/n1${zipEntry.url}`);
  expect(zipView.status).toBe(200);
  expect(await zipView.text()).toContain('<meta name="ahub-multi-node">');
  expect(
    (await fetch(`${hubOrigin}/nodes/n1/files/00000000-0000-4000-8000-000000000000/view`)).status,
  ).toBe(200);

  // Proxied preview API returns content for text previews and null content for fallback previews.
  const api = await fetch(`${hubOrigin}/api/nodes/n1/v1/files/${mdEntry.id}`);
  expect(api.status).toBe(200);
  expect(await api.json()).toMatchObject({ id: mdEntry.id, content: "# Doc" });
  const zipApi = await fetch(`${hubOrigin}/api/nodes/n1/v1/files/${zipEntry.id}`);
  expect(zipApi.status).toBe(200);
  expect(await zipApi.json()).toMatchObject({
    id: zipEntry.id,
    preview: null,
    content: null,
  });

  const audioUrl = `${hubOrigin}/nodes/n1${audioEntry.downloadUrl}?inline=1`;
  const audioETag = `"hosted-${audioEntry.id}"`;
  const proxiedRange = await fetch(audioUrl, {
    headers: { Range: "bytes=5-9", "If-Range": audioETag },
  });
  expect(proxiedRange.status).toBe(206);
  expect(proxiedRange.headers.get("etag")).toBe(audioETag);
  expect(proxiedRange.headers.get("content-type")).toBe("audio/mpeg");
  expect(proxiedRange.headers.get("content-disposition")).toContain("inline;");
  expect(proxiedRange.headers.get("accept-ranges")).toBe("bytes");
  expect(proxiedRange.headers.get("content-range")).toBe("bytes 5-9/15");
  expect(await proxiedRange.text()).toBe("01234");
  const proxiedConditional = await fetch(audioUrl, {
    headers: { "If-None-Match": `W/${audioETag}`, Range: "bytes=999-" },
  });
  expect(proxiedConditional.status).toBe(304);
  expect(proxiedConditional.headers.get("etag")).toBe(audioETag);
  expect(proxiedConditional.headers.get("cache-control")).toBe("private, max-age=86400");
  expect(await proxiedConditional.text()).toBe("");
});
