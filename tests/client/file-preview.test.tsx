// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FilePreviewPage } from "../../src/client/components/FilePreviewPage";
import { MessageItem, safeUrlTransform } from "../../src/client/components/MessageItem";

const SAMPLE_ID = "11111111-2222-4333-8444-555555555555";

afterEach(() => {
  window.history.replaceState(null, "", "/app/");
});

describe("hosted file links and preview page", () => {
  it("accepts canonical file view URLs and renders appropriate link attributes", () => {
    expect(safeUrlTransform(`/files/${SAMPLE_ID}/view`)).toBe(`/files/${SAMPLE_ID}/view`);
    expect(safeUrlTransform(`/files/${SAMPLE_ID}`)).toBe("");
    expect(safeUrlTransform(`/files/${SAMPLE_ID}/other`)).toBe("");
    expect(safeUrlTransform("/files/not-a-uuid")).toBe("");

    window.history.replaceState(null, "", "/app/nodes/n1/sessions/session-00000000000001");
    render(
      <MessageItem
        item={{
          id: "m1",
          ordinal: 0,
          kind: "message",
          role: "assistant",
          phase: "response",
          itemType: null,
          timestamp: null,
          markdown: `[Notes](/files/${SAMPLE_ID}/view)`,
        }}
      />,
    );

    const notes = screen.getByRole("link", { name: "Notes" });
    expect(notes).toHaveAttribute("href", `/nodes/n1/files/${SAMPLE_ID}/view`);
    expect(notes).toHaveAttribute("target", "_blank");
    expect(notes).not.toHaveAttribute("download");
  });

  it("renders markdown preview with a forced download button", async () => {
    window.history.replaceState(null, "", `/nodes/n1/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "notes.md",
          title: "Release Notes",
          size: 2048,
          preview: "markdown",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: "## Highlights\n\n- Fast downloads",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<FilePreviewPage />);

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Release Notes" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("heading", { name: "Highlights" })).toBeInTheDocument();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("href", `/nodes/n1/files/${SAMPLE_ID}`);
    expect(download).toHaveAttribute("download", "notes.md");
  });

  it("pretty-prints valid JSON and falls back cleanly on 404", async () => {
    window.history.replaceState(null, "", `/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "config.json",
          title: "Config",
          size: 16,
          preview: "json",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: '{"a":1,"b":true}',
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { unmount } = render(<FilePreviewPage />);
    await waitFor(() => expect(screen.getByText(/"a": 1/)).toBeInTheDocument());
    unmount();

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: "not_found", message: "Missing" } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<FilePreviewPage />);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("File not found or already cleaned up."),
    );
  });

  it("renders fallback file info and download action when inline preview is unavailable", async () => {
    window.history.replaceState(null, "", `/nodes/n1/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "release.zip",
          title: "Release Archive",
          size: 2 * 1024 * 1024,
          preview: null,
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<FilePreviewPage />);

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Release Archive" })).toBeInTheDocument(),
    );
    expect(screen.getByText("release.zip")).toBeInTheDocument();
    expect(screen.getByText("2.00 MiB")).toBeInTheDocument();
    expect(screen.getByText("Preview unavailable. Download the file below.")).toBeInTheDocument();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("href", `/nodes/n1/files/${SAMPLE_ID}`);
    expect(download).toHaveAttribute("download", "release.zip");

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/nodes/n1/files/${SAMPLE_ID}`,
      ),
    );
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("renders a shared image through the Node and keeps the download on decode failure", async () => {
    window.history.replaceState(null, "", `/nodes/n1/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        id: SAMPLE_ID,
        filename: "photo.png",
        title: "Shared photo",
        size: 1024,
        preview: "image",
        createdAt: "2026-11-28T00:00:00.000Z",
        url: `/files/${SAMPLE_ID}/view`,
        downloadUrl: `/files/${SAMPLE_ID}`,
        content: null,
      }),
    );
    render(<FilePreviewPage />);

    const image = await screen.findByRole("img", { name: "photo.png" });
    expect(image).toHaveAttribute("src", `/nodes/n1/files/${SAMPLE_ID}?inline=1`);
    fireEvent.error(image);
    expect(screen.getByRole("alert")).toHaveTextContent("Preview unavailable.");
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      `/nodes/n1/files/${SAMPLE_ID}`,
    );
  });

  it("renders inline audio and video players with fallback on media error", async () => {
    window.history.replaceState(null, "", `/nodes/n1/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "recording.mp3",
          title: "Voice Memo",
          size: 4096,
          preview: "audio",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { container, unmount } = render(<FilePreviewPage />);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Voice Memo" })).toBeInTheDocument(),
    );
    const audio = container.querySelector("audio");
    expect(audio).not.toBeNull();
    expect(audio).toHaveAttribute("src", `/nodes/n1/files/${SAMPLE_ID}?inline=1`);
    expect(audio).toHaveAttribute("preload", "metadata");
    fireEvent.error(audio!);
    expect(
      screen.getByText(
        "Unable to play this media file in the browser. Download the file to view it.",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Download" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Copy link" })).toHaveLength(1);
    unmount();

    window.history.replaceState(null, "", `/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "demo.mp4",
          title: "Demo Clip",
          size: 8192,
          preview: "video",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const videoView = render(<FilePreviewPage />);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Demo Clip" })).toBeInTheDocument(),
    );
    const video = videoView.container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video).toHaveAttribute("src", `/files/${SAMPLE_ID}?inline=1`);
    expect(video).toHaveAttribute("preload", "metadata");
  });

  it("redirects PDF previews directly to the inline file URL", async () => {
    const replace = vi.fn();
    vi.stubGlobal("location", {
      pathname: `/nodes/n1/files/${SAMPLE_ID}/view`,
      origin: window.location.origin,
      replace,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "manual.pdf",
          title: "Manual",
          size: 1024,
          preview: "pdf",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<FilePreviewPage />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(`/nodes/n1/files/${SAMPLE_ID}?inline=1`),
    );
  });

  it("loads uploaded attachment previews via the unified FilePreviewPage", async () => {
    const sessionId = "session-00000000000001";
    window.history.replaceState(null, "", `/nodes/n1/uploads/${sessionId}/${SAMPLE_ID}/view`);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "notes.md",
          title: "notes.md",
          size: 16,
          preview: "markdown",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/uploads/${sessionId}/${SAMPLE_ID}/view`,
          downloadUrl: `/uploads/${sessionId}/${SAMPLE_ID}`,
          content: "## Uploaded Notes",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<FilePreviewPage upload={{ sessionId, attachmentId: SAMPLE_ID }} />);

    expect(await screen.findByRole("heading", { name: "Uploaded Notes" })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      `/api/nodes/n1/v1/sessions/${sessionId}/uploads/${SAMPLE_ID}`,
      expect.anything(),
    );
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      `/nodes/n1/uploads/${sessionId}/${SAMPLE_ID}`,
    );
  });
});
