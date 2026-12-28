import { describe, expect, it } from "vitest";

import {
  MAX_SESSION_TITLE_CHARS,
  sessionTitleFromMarkdown,
  truncateText,
} from "../../src/server/domain/session-text.js";
import { VOICE_INSTRUCTION_TITLE, VOICE_RECORDING_INSTRUCTION } from "../../src/shared/uploads.js";

describe("session title text", () => {
  it("does not split a UTF-16 surrogate pair at the code-unit limit", () => {
    const prefix = "x".repeat(3);

    expect(truncateText(`${prefix}😀tail`, 4)).toEqual({
      text: prefix,
      truncated: true,
    });
  });

  it("uses a Setext heading for the session title", () => {
    expect(sessionTitleFromMarkdown("intro\n\nSetext level one\n================")).toBe(
      "Setext level one",
    );
  });

  it("uses the first H1 or H2 in document order and extracts plain text", () => {
    expect(
      sessionTitleFromMarkdown(
        "## **First** [heading](https://example.com) with `code`\n\n# Later heading",
      ),
    ).toBe("First heading with code");
  });

  it("ignores headings inside fenced code", () => {
    expect(sessionTitleFromMarkdown("Fallback line\n\n```md\n# Fenced heading\n```")).toBe(
      "Fallback line",
    );
  });

  it("bounds a Markdown heading to the session title limit", () => {
    const heading = "x".repeat(MAX_SESSION_TITLE_CHARS + 1);
    expect(sessionTitleFromMarkdown(`# ${heading}`)).toBe(
      heading.slice(0, MAX_SESSION_TITLE_CHARS),
    );
  });

  it("safely falls back when Markdown nesting exceeds the title traversal limit", () => {
    const markdown = `${"> ".repeat(5_000)}# Deep heading`;
    expect(sessionTitleFromMarkdown(markdown)).not.toBe("Deep heading");
  });

  it("skips leading lists before extracting the title and falls back when nothing follows", () => {
    const cases: readonly [string, string | null][] = [
      [
        '1. /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)\n\nInvestigate login error',
        "Investigate login error",
      ],
      [
        '1. /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)\n\nIntro\n\n## Actual heading',
        "Actual heading",
      ],
      ["1. First item\n\n- Second list\n\nBody after lists", "Body after lists"],
      ["- # Heading inside leading list\n\nBody after list", "Body after list"],
      [
        '1. /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)',
        '1. /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)',
      ],
      [
        `Voice instruction: /tmp/uploads/session/uuid.weba (upload: "recording.weba", audio/webm)\n${VOICE_RECORDING_INSTRUCTION}`,
        VOICE_INSTRUCTION_TITLE,
      ],
      [
        `Voice instruction: "/tmp/my uploads/session/uuid.weba" (upload: "recording.weba", audio/webm)\n${VOICE_RECORDING_INSTRUCTION}`,
        VOICE_INSTRUCTION_TITLE,
      ],
      [
        `1. /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)\n\nVoice instruction: /tmp/uploads/session/uuid.weba (upload: "recording.weba", audio/webm;codecs=opus)\n${VOICE_RECORDING_INSTRUCTION}`,
        VOICE_INSTRUCTION_TITLE,
      ],
      [
        `  Voice instruction: /tmp/uploads/session/uuid.weba (upload: "recording.weba", audio/webm)\n${VOICE_RECORDING_INSTRUCTION}`,
        'Voice instruction: /tmp/uploads/session/uuid.weba (upload: "recording.weba", aud',
      ],
      [
        `1. /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)\n\n  Voice instruction: /tmp/uploads/session/uuid.weba (upload: "recording.weba", audio/webm)\n${VOICE_RECORDING_INSTRUCTION}`,
        'Voice instruction: /tmp/uploads/session/uuid.weba (upload: "recording.weba", aud',
      ],
      [
        `Voice instruction: /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)\n${VOICE_RECORDING_INSTRUCTION}`,
        'Voice instruction: /tmp/uploads/session/uuid.png (upload: "shot.png", image/png)',
      ],
      [
        `1. /tmp/uploads/session/uuid.weba (upload: "recording.weba", audio/webm)\n\n${VOICE_RECORDING_INSTRUCTION}`,
        VOICE_RECORDING_INSTRUCTION.slice(0, MAX_SESSION_TITLE_CHARS),
      ],
      ["- # Heading in list-only message", "Heading in list-only message"],
    ];
    for (const [markdown, expected] of cases) {
      expect(sessionTitleFromMarkdown(markdown)).toBe(expected);
    }
  });
});
