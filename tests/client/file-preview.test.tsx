// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FilePreviewPage } from "../../src/client/components/FilePreviewPage";
import { MessageItem, safeUrlTransform } from "../../src/client/components/MessageItem";

const SAMPLE_ID = "11111111-2222-4333-8444-555555555555";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  it("uses native downloads and keeps preview links standard in iOS standalone mode", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone", standalone: true });
    window.history.replaceState(null, "", "/app/nodes/n1/sessions/session-00000000000001");
    const { unmount } = render(
      <MessageItem
        item={{
          id: "m2",
          ordinal: 1,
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
    unmount();

    window.history.replaceState(null, "", `/nodes/n1/files/${SAMPLE_ID}/view`);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          filename: "notes.md",
          title: "Release Notes",
          size: 128,
          preview: "markdown",
          createdAt: "2026-11-28T00:00:00.000Z",
          url: `/files/${SAMPLE_ID}/view`,
          downloadUrl: `/files/${SAMPLE_ID}`,
          content: "# Hi",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<FilePreviewPage />);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Release Notes" })).toBeInTheDocument(),
    );
    const download = screen.getByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("href", `/nodes/n1/files/${SAMPLE_ID}`);
    expect(download).toHaveAttribute("download", "notes.md");
  });
});
