// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MessageItem } from "../../src/client/components/MessageItem";
import {
  canHighlightCode,
  highlightCode,
  highlightCodeSync,
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_LINES,
  resetCodeHighlighterForTests,
  resolveHighlightLanguage,
} from "../../src/client/markdown-code-highlight";

function codeMessage(markdown: string) {
  return (
    <MessageItem
      item={{
        kind: "message",
        id: "code-1",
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

describe("Markdown code highlighting", () => {
  afterEach(() => {
    resetCodeHighlighterForTests();
  });

  it("resolves supported language aliases and skips unsupported or oversized code", () => {
    const cases: Array<[string | null | undefined, string | null]> = [
      ["ts", "typescript"],
      ["TSX", "typescript"],
      ["sh", "bash"],
      ["yml", "yaml"],
      ["toml", "ini"],
      ["patch", "diff"],
      ["html", "xml"],
      ["python title=demo.py", "python"],
      ["plaintext", null],
      ["unknownlang", null],
      ["constructor", null],
      ["", null],
      [null, null],
      [undefined, null],
    ];
    for (const [input, expected] of cases) {
      expect(resolveHighlightLanguage(input)).toBe(expected);
    }

    expect(canHighlightCode("", "ts")).toBeNull();
    expect(canHighlightCode("const x = 1;", "ts")).toBe("typescript");
    expect(canHighlightCode("x".repeat(MAX_HIGHLIGHT_CHARS + 1), "ts")).toBeNull();
    expect(canHighlightCode("x\n".repeat(MAX_HIGHLIGHT_LINES), "ts")).toBeNull();
  });

  it("loads the highlighter lazily, recovers from transient load failures, and caches sync highlighting", async () => {
    let attempts = 0;
    resetCodeHighlighterForTests(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Chunk load failed");
      return (code, language) => `<span class="hljs-keyword">${language}</span>:${code}`;
    });

    expect(highlightCodeSync("const a = 1;", "ts")).toBeNull();
    await expect(highlightCode("const a = 1;", "ts")).resolves.toBeNull();
    await expect(highlightCode("const a = 1;", "ts")).resolves.toBe(
      '<span class="hljs-keyword">typescript</span>:const a = 1;',
    );
    expect(attempts).toBe(2);
    expect(highlightCodeSync("const b = 2;", "ts")).toBe(
      '<span class="hljs-keyword">typescript</span>:const b = 2;',
    );
  });

  it("highlights fenced code blocks safely while leaving unknown languages plain", async () => {
    const { container } = render(
      codeMessage(
        [
          "```ts",
          'const greeting = "<script>alert(1)</script>";',
          "```",
          "",
          "```unknownlang",
          "plain output line",
          "```",
        ].join("\n"),
      ),
    );

    await waitFor(() => {
      expect(container.querySelector("code.hljs.language-typescript")).not.toBeNull();
    });

    const tsCode = container.querySelector("code.hljs.language-typescript");
    expect(tsCode?.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(tsCode?.querySelector(".hljs-string")?.textContent).toBe('"<script>alert(1)</script>"');
    expect(container.querySelector("script")).toBeNull();

    const regions = screen.getAllByRole("region", { name: "Scrollable code block" });
    expect(regions).toHaveLength(2);
    expect(regions[1].querySelector("code.hljs")).toBeNull();
    expect(regions[1].textContent).toContain("plain output line");
  });
});
