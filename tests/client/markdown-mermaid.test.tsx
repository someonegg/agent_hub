import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MessageItem } from "../../src/client/components/MessageItem";
import {
  normalizeMermaidSvg,
  renderMermaidDiagram,
  resetMermaidRendererForTests,
} from "../../src/client/markdown-mermaid";
import { resetPreferencesForTests, updatePreferences } from "../../src/client/state/preferences";

// @vitest-environment jsdom

const { initializeMock, renderMock } = vi.hoisted(() => ({
  initializeMock: vi.fn(),
  renderMock: vi.fn(),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

function mermaidMessage(markdown: string) {
  return (
    <MessageItem
      item={{
        kind: "message",
        id: "mermaid-1",
        ordinal: 1,
        timestamp: null,
        role: "assistant",
        phase: "response",
        itemType: null,
        markdown,
      }}
    />
  );
}

describe("Mermaid Markdown rendering", () => {
  let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetMermaidRendererForTests();
    resetPreferencesForTests();
    initializeMock.mockReset();
    renderMock.mockReset();
    let nextBlobId = 0;
    createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => `blob:mermaid-${++nextBlobId}`);
    revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  afterEach(() => {
    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    resetMermaidRendererForTests();
    resetPreferencesForTests();
  });

  it("normalizes Mermaid SVG dimensions from viewBox while preserving invalid inputs", () => {
    const cases: Array<[string, string]> = [
      [
        '<svg id="m1" width="100%" style="max-width: 420px" viewBox="0 0 320.4 180.1"><g/></svg>',
        '<svg id="m1" style="max-width: 420px" viewBox="0 0 320.4 180.1" xmlns="http://www.w3.org/2000/svg" width="321" height="181"><g/></svg>',
      ],
      [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100%" height="50"><g/></svg>',
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50"><g/></svg>',
      ],
      ["<svg><g/></svg>", "<svg><g/></svg>"],
      ['<svg viewBox="0 0 0 50"><g/></svg>', '<svg viewBox="0 0 0 50"><g/></svg>'],
    ];
    for (const [input, expected] of cases) {
      expect(normalizeMermaidSvg(input)).toBe(expected);
    }
  });

  it("recovers from transient module load failures and failed queued renders", async () => {
    let attempts = 0;
    resetMermaidRendererForTests(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Chunk load failed");
      return { initialize: initializeMock, render: renderMock };
    });

    await expect(renderMermaidDiagram("graph TD\nA-->B", "cold")).rejects.toThrow(
      "Chunk load failed",
    );

    renderMock
      .mockRejectedValueOnce(new Error("Syntax error"))
      .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 80 40"><g/></svg>' });

    const first = renderMermaidDiagram("bad diagram", "cold");
    const second = renderMermaidDiagram("graph TD\nA-->B", "cold");
    await expect(first).rejects.toThrow("Syntax error");
    await expect(second).resolves.toContain('width="80" height="40"');
    expect(attempts).toBe(2);
  });

  it("renders Mermaid diagrams, toggles source code, copies source, and updates on theme change", async () => {
    const user = userEvent.setup();
    renderMock.mockResolvedValue({
      svg: '<svg viewBox="0 0 240 120" width="100%"><g><text>Flow</text></g></svg>',
    });

    const source = "flowchart TD\n    A[Start] --> B[End]";
    const view = render(mermaidMessage(`\`\`\`mermaid\n${source}\n\`\`\``));

    const diagram = await screen.findByRole("img", { name: "Mermaid diagram" });
    expect(diagram).toHaveAttribute("src", "blob:mermaid-1");
    expect(screen.getByRole("region", { name: "Scrollable diagram" })).toContainElement(diagram);
    expect(initializeMock).toHaveBeenCalledTimes(1);
    expect(initializeMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        securityLevel: "strict",
        startOnLoad: false,
        suppressErrorRendering: true,
        theme: "base",
      }),
    );

    const toggleToCode = screen.getByRole("button", { name: "Code" });
    expect(toggleToCode).not.toHaveAttribute("aria-pressed");
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
    await user.click(toggleToCode);
    expect(screen.queryByRole("img", { name: "Mermaid diagram" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.getByRole("region", { name: "Scrollable code block" })).toHaveTextContent(
      "flowchart TD",
    );

    await user.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await navigator.clipboard.readText()).toBe(source);

    const toggleToDiagram = screen.getByRole("button", { name: "Diagram" });
    expect(toggleToDiagram).not.toHaveAttribute("aria-pressed");
    await user.click(toggleToDiagram);
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
    expect(screen.getByRole("img", { name: "Mermaid diagram" })).toHaveAttribute(
      "src",
      "blob:mermaid-1",
    );

    act(() => {
      updatePreferences({ theme: "warm" });
    });
    await waitFor(() => {
      expect(screen.getByRole("img", { name: "Mermaid diagram" })).toHaveAttribute(
        "src",
        "blob:mermaid-2",
      );
    });
    expect(initializeMock).toHaveBeenCalledTimes(2);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:mermaid-1");

    view.unmount();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:mermaid-2");
  });

  it("ignores stale in-flight results and skips superseded queued renders", async () => {
    let resolveFirst!: (value: { svg: string }) => void;
    renderMock
      .mockImplementationOnce(
        () =>
          new Promise<{ svg: string }>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 200 100"><g/></svg>' });

    const message = (source: string) => mermaidMessage(`\`\`\`mermaid\n${source}\n\`\`\``);

    const view = render(message("flowchart TD\nA-->B"));
    await waitFor(() => {
      expect(renderMock).toHaveBeenCalledTimes(1);
    });

    view.rerender(message("flowchart TD\nA-->C"));
    view.rerender(message("flowchart TD\nA-->D"));
    resolveFirst({ svg: '<svg viewBox="0 0 100 50"><g/></svg>' });

    const diagram = await screen.findByRole("img", { name: "Mermaid diagram" });
    expect(diagram).toHaveAttribute("src", "blob:mermaid-1");
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(renderMock).toHaveBeenCalledTimes(2);
    expect(renderMock).toHaveBeenLastCalledWith(expect.any(String), "flowchart TD\nA-->D");
  });

  it("falls back to source code on render failure, empty source, or image decode error", async () => {
    renderMock
      .mockRejectedValueOnce(new Error("Parse error"))
      .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 120 60"><g/></svg>' });

    render(
      mermaidMessage(
        [
          "```mermaid\ninvalid >>> syntax\n```",
          "```mermaid\n   \n```",
          "```mermaid\nflowchart TD\nX-->Y\n```",
        ].join("\n\n"),
      ),
    );

    const img = await screen.findByRole("img", { name: "Mermaid diagram" });
    await waitFor(() => {
      expect(screen.getAllByText("Diagram preview unavailable")).toHaveLength(2);
    });

    fireEvent.error(img);
    await waitFor(() => {
      expect(screen.getAllByText("Diagram preview unavailable")).toHaveLength(3);
    });
    expect(screen.queryByRole("img", { name: "Mermaid diagram" })).toBeNull();
    expect(screen.getByText("invalid >>> syntax")).toBeInTheDocument();
  });

  it("supports inline zoom in, zoom out, and reset relative to default rendered width", async () => {
    const user = userEvent.setup();
    renderMock.mockResolvedValue({
      svg: '<svg viewBox="0 0 800 600"><g><text>Arch</text></g></svg>',
    });

    render(mermaidMessage("```mermaid\nflowchart TB\nA-->B\n```"));
    const img = await screen.findByRole("img", { name: "Mermaid diagram" });
    const zoomOut = screen.getByRole("button", { name: "Zoom out" });
    const reset = screen.getByRole("button", { name: "Reset zoom" });
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    expect(zoomOut).toBeDisabled();
    expect(reset).toBeDisabled();
    expect(reset).toHaveTextContent("100%");
    expect(img).not.toHaveClass("is-zoomed");

    // Clicking zoom before the image has a measurable width keeps zoom at 100%.
    await user.click(zoomIn);
    expect(reset).toHaveTextContent("100%");
    expect(reset).toBeDisabled();
    expect(img).not.toHaveClass("is-zoomed");

    vi.spyOn(img, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 320, 240));

    await user.click(zoomIn);
    expect(reset).toHaveTextContent("150%");
    expect(reset).not.toBeDisabled();
    expect(zoomOut).not.toBeDisabled();
    expect(img).toHaveClass("is-zoomed");
    expect(img).toHaveStyle({ width: "480px" });

    await user.click(zoomIn);
    expect(reset).toHaveTextContent("200%");
    expect(img).toHaveStyle({ width: "640px" });

    await user.click(zoomOut);
    expect(reset).toHaveTextContent("150%");
    expect(img).toHaveStyle({ width: "480px" });

    await user.click(reset);
    expect(reset).toHaveTextContent("100%");
    expect(reset).toBeDisabled();
    expect(zoomOut).toBeDisabled();
    expect(img).not.toHaveClass("is-zoomed");
    expect(img.style.width).toBe("");

    await user.click(screen.getByRole("button", { name: "Code" }));
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
  });
});
