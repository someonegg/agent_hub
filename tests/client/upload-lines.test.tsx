// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { MessageItem as Message } from "../../src/shared/domain";
import { formatVoiceInstruction, VOICE_INSTRUCTION_PROMPT_PREFIX } from "../../src/shared/uploads";

import { MessageItem } from "../../src/client/components/MessageItem";
import {
  formatUploadLine,
  formatVoiceInstructionMessage,
  parseUploadLine,
  splitLeadingUploadLines,
} from "../../src/client/upload-lines";

const SESSION_ID = "x-session-123";
const PNG_ID = "550e8400-e29b-41d4-a716-446655440000";
const PDF_ID = "660e8400-e29b-41d4-a716-446655440001";
const BMP_ID = "770e8400-e29b-41d4-a716-446655440002";

const AUDIO_ID = "4b20b357-465d-4a00-a690-83dcc80ca956";
const RECORDING = {
  path: `/tmp/uploads/${SESSION_ID}/${AUDIO_ID}.weba`,
  filename: "recording-123.weba",
  type: "audio/webm",
};
const SCREENSHOT = {
  path: `/tmp/uploads/${SESSION_ID}/${PNG_ID}.png`,
  filename: "schedule.png",
  type: "image/png",
};

function userMessage(markdown: string): Message {
  return {
    kind: "message",
    id: "m1",
    ordinal: 1,
    timestamp: null,
    role: "user",
    phase: null,
    itemType: null,
    markdown,
  };
}

describe("upload-lines", () => {
  it("formats and parses ordered upload lines without size", () => {
    const line = formatUploadLine(1, {
      path: `/Users/dev/.agent-hub/uploads/${SESSION_ID}/${PNG_ID}.png`,
      filename: 'screen "shot" (1), final.png',
      type: "image/png",
    });
    expect(line).toBe(
      `1. /Users/dev/.agent-hub/uploads/${SESSION_ID}/${PNG_ID}.png (upload: "screen \\"shot\\" (1), final.png", image/png)`,
    );
    expect(parseUploadLine(line, SESSION_ID)).toEqual({
      ordinal: 1,
      id: PNG_ID,
      path: `/Users/dev/.agent-hub/uploads/${SESSION_ID}/${PNG_ID}.png`,
      filename: 'screen "shot" (1), final.png',
      type: "image/png",
    });
  });

  it("handles paths with spaces and rejects mismatched sessions or legacy bare paths", () => {
    const quoted = formatUploadLine(2, {
      path: `/Users/my user/uploads/${SESSION_ID}/${PDF_ID}.pdf`,
      filename: "spec.pdf",
      type: "application/pdf",
    });
    expect(quoted).toBe(
      `2. "/Users/my user/uploads/${SESSION_ID}/${PDF_ID}.pdf" (upload: "spec.pdf", application/pdf)`,
    );
    expect(parseUploadLine(quoted, SESSION_ID)?.id).toBe(PDF_ID);
    expect(parseUploadLine(quoted, "other-session")).toBeNull();
    expect(
      parseUploadLine(`- /Users/dev/uploads/${SESSION_ID}/${PNG_ID}.png`, SESSION_ID),
    ).toBeNull();
  });

  it("splits only leading upload lines and keeps body text intact", () => {
    const line1 = formatUploadLine(1, {
      path: `/tmp/uploads/${SESSION_ID}/${PNG_ID}.png`,
      filename: "a.png",
      type: "image/png",
    });
    const line2 = formatUploadLine(2, {
      path: `/tmp/uploads/${SESSION_ID}/${PDF_ID}.pdf`,
      filename: "b.pdf",
      type: "application/pdf",
    });
    const result = splitLeadingUploadLines(`${line1}\n${line2}\n\nLook at #1`, SESSION_ID);
    expect(result.uploads.map((item) => [item.ordinal, item.id, item.filename])).toEqual([
      [1, PNG_ID, "a.png"],
      [2, PDF_ID, "b.pdf"],
    ]);
    expect(result.body).toBe("Look at #1");
  });

  it("round-trips unicode line separators, invalid MIME fallbacks, Windows paths, and extensionless files", () => {
    const separatorLine = formatUploadLine(1, {
      path: `C:\\uploads\\${SESSION_ID}\\${PNG_ID}`,
      filename: "a\u2028b\u2029.png",
      type: 'text/plain; name="a)b"',
    });
    expect(parseUploadLine(separatorLine, SESSION_ID)).toEqual({
      ordinal: 1,
      id: PNG_ID,
      path: `C:\\uploads\\${SESSION_ID}\\${PNG_ID}`,
      filename: "a\u2028b\u2029.png",
      type: "application/octet-stream",
    });

    const emptyMeta = formatUploadLine(1, {
      path: `/tmp/uploads/${SESSION_ID}/${PDF_ID}.pdf`,
      filename: "   ",
      type: "text/plain\ninjected",
    });
    expect(parseUploadLine(emptyMeta, SESSION_ID)).toEqual({
      ordinal: 1,
      id: PDF_ID,
      path: `/tmp/uploads/${SESSION_ID}/${PDF_ID}.pdf`,
      filename: "file",
      type: "application/octet-stream",
    });
    expect(
      parseUploadLine(
        `1. /tmp/uploads/${SESSION_ID}/${PNG_ID}.png (upload: "   ", image/png)`,
        SESSION_ID,
      ),
    ).toBeNull();
  });

  it("requires 1-based sequential ordinals and a blank-line or EOF boundary", () => {
    const line1 = formatUploadLine(1, {
      path: `/tmp/uploads/${SESSION_ID}/${PNG_ID}.png`,
      filename: "a.png",
      type: "image/png",
    });
    const line2 = formatUploadLine(2, {
      path: `/tmp/uploads/${SESSION_ID}/${PDF_ID}.pdf`,
      filename: "b.pdf",
      type: "application/pdf",
    });
    const line3 = formatUploadLine(3, {
      path: `/tmp/uploads/${SESSION_ID}/${BMP_ID}.bmp`,
      filename: "c.bmp",
      type: "image/bmp",
    });
    expect(splitLeadingUploadLines(line2, SESSION_ID).uploads).toEqual([]);
    expect(splitLeadingUploadLines(`${line1}\n${line3}`, SESSION_ID).uploads).toEqual([]);
    expect(splitLeadingUploadLines(`${line1}\n2. regular item`, SESSION_ID).uploads).toEqual([]);
    expect(splitLeadingUploadLines(line1, SESSION_ID)).toEqual({
      uploads: [expect.objectContaining({ ordinal: 1, id: PNG_ID })],
      voiceRecording: null,
      body: "",
    });
  });

  it("recognizes voice instruction messages only for a trailing audio voice prompt", () => {
    const spacedRecording = {
      ...RECORDING,
      path: `/Users/my user/uploads/${SESSION_ID}/${AUDIO_ID}.weba`,
    };
    const backtickRecording = {
      ...RECORDING,
      path: `/Users/my\`dir/uploads/${SESSION_ID}/${AUDIO_ID}.weba`,
    };
    const otherSessionRecording = {
      ...RECORDING,
      path: `/tmp/uploads/other-session/${AUDIO_ID}.weba`,
    };
    const invalidVoiceBody = formatVoiceInstruction(SCREENSHOT.path);
    const cases = [
      {
        markdown: formatVoiceInstructionMessage(RECORDING, []),
        expectedBody: "",
        expectedVoiceId: AUDIO_ID,
        expectedUploads: [],
      },
      {
        markdown: formatVoiceInstructionMessage(spacedRecording, [SCREENSHOT]),
        expectedBody: "",
        expectedVoiceId: AUDIO_ID,
        expectedUploads: [[1, PNG_ID]],
      },
      {
        markdown: formatVoiceInstructionMessage(backtickRecording, []),
        expectedBody: "",
        expectedVoiceId: AUDIO_ID,
        expectedUploads: [],
      },
      {
        markdown: `${formatUploadLine(1, RECORDING)}\n\nPlease transcribe this`,
        expectedBody: "Please transcribe this",
        expectedVoiceId: null,
        expectedUploads: [[1, AUDIO_ID]],
      },
      {
        markdown: invalidVoiceBody,
        expectedBody: invalidVoiceBody,
        expectedVoiceId: null,
        expectedUploads: [],
      },
      {
        markdown: `${formatUploadLine(1, SCREENSHOT)}\n\n${invalidVoiceBody}`,
        expectedBody: invalidVoiceBody,
        expectedVoiceId: null,
        expectedUploads: [[1, PNG_ID]],
      },
      {
        markdown: formatVoiceInstructionMessage(otherSessionRecording, [SCREENSHOT]),
        expectedBody: formatVoiceInstruction(otherSessionRecording.path),
        expectedVoiceId: null,
        expectedUploads: [[1, PNG_ID]],
      },
    ];
    for (const testCase of cases) {
      const result = splitLeadingUploadLines(testCase.markdown, SESSION_ID);
      expect(result.uploads.map((item) => [item.ordinal, item.id])).toEqual(
        testCase.expectedUploads,
      );
      expect(result.voiceRecording?.id ?? null).toBe(testCase.expectedVoiceId);
      expect(result.body).toBe(testCase.expectedBody);
    }
  });
});

describe("MessageItem upload rendering", () => {
  it("renders ordered upload links to unified preview and thumbnails only when supported", () => {
    const markdown = [
      formatUploadLine(1, {
        path: `/tmp/uploads/${SESSION_ID}/${PNG_ID}.png`,
        filename: "photo.png",
        type: "image/png",
      }),
      formatUploadLine(2, {
        path: `/tmp/uploads/${SESSION_ID}/${PDF_ID}.pdf`,
        filename: "spec.pdf",
        type: "application/pdf",
      }),
      formatUploadLine(3, {
        path: `/tmp/uploads/${SESSION_ID}/${BMP_ID}.bmp`,
        filename: "raw.bmp",
        type: "image/bmp",
      }),
      "",
      "Please review item 1.",
    ].join("\n");

    render(<MessageItem item={userMessage(markdown)} sessionId={SESSION_ID} />);

    const pngLink = screen.getByRole("link", { name: "photo.png" });
    expect(pngLink).toHaveAttribute("href", `/uploads/${SESSION_ID}/${PNG_ID}/view`);
    expect(pngLink).toHaveAttribute("target", "_blank");
    const pdfLink = screen.getByRole("link", { name: "spec.pdf" });
    expect(pdfLink).toHaveAttribute("href", `/uploads/${SESSION_ID}/${PDF_ID}/view`);
    const bmpLink = screen.getByRole("link", { name: "raw.bmp" });
    expect(bmpLink).toHaveAttribute("href", `/uploads/${SESSION_ID}/${BMP_ID}/view`);

    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute("src", `/uploads/${SESSION_ID}/${PNG_ID}/thumbnail`);
    expect(images[0]).toHaveAttribute("loading", "lazy");

    expect(screen.getByText("Please review item 1.")).toBeInTheDocument();

    fireEvent.error(images[0]!);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "photo.png" })).toBeInTheDocument();
  });

  it("does not transform assistant messages or legacy bare upload paths", () => {
    const line = formatUploadLine(1, {
      path: `/tmp/uploads/${SESSION_ID}/${PNG_ID}.png`,
      filename: "photo.png",
      type: "image/png",
    });
    render(
      <>
        <MessageItem
          item={{ ...userMessage(line), id: "a1", role: "assistant", phase: "response" }}
          sessionId={SESSION_ID}
        />
        <MessageItem
          item={userMessage(`- /tmp/uploads/${SESSION_ID}/${PNG_ID}.png`)}
          sessionId={SESSION_ID}
        />
      </>,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("plays audio on demand in the conversation and keeps the history link on failure", () => {
    const line = formatUploadLine(1, {
      path: `/tmp/uploads/${SESSION_ID}/${AUDIO_ID}.webm`,
      filename: "recording.webm",
      type: "audio/webm",
    });
    const { container } = render(
      <MessageItem item={userMessage(line + "\n\n测试")} sessionId={SESSION_ID} />,
    );
    const audio = container.querySelector("audio")!;
    expect(audio).toHaveAttribute("src", `/uploads/${SESSION_ID}/${AUDIO_ID}?inline=1`);
    expect(audio.controls).toBe(true);
    expect(audio.preload).toBe("none");
    expect(audio.autoplay).toBe(false);
    expect(audio.closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "recording.webm" })).toBeInTheDocument();
    expect(screen.getByText("测试")).toBeInTheDocument();
    fireEvent.error(audio);
    expect(audio).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "recording.webm" })).toHaveAttribute(
      "href",
      `/uploads/${SESSION_ID}/${AUDIO_ID}/view`,
    );
  });

  it("hides the voice recording boilerplate prompt and labels the message as a voice instruction", () => {
    const markdown = formatVoiceInstructionMessage(RECORDING, [SCREENSHOT]);
    const { container } = render(
      <MessageItem item={userMessage(markdown)} sessionId={SESSION_ID} />,
    );
    expect(container.querySelector(".event-label")?.textContent).toContain("Voice instruction");
    expect(screen.queryByText(VOICE_INSTRUCTION_PROMPT_PREFIX, { exact: false })).toBeNull();
    const audio = container.querySelector("audio")!;
    expect(audio).toHaveAttribute("src", `/uploads/${SESSION_ID}/${AUDIO_ID}?inline=1`);
    expect(audio.closest("ol")).toBeNull();
    const attachment = screen.getByRole("listitem");
    expect(attachment).toHaveTextContent("schedule.png");
    expect(attachment).not.toHaveAttribute("value");
    expect(screen.queryByRole("link", { name: "Voice instruction" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "schedule.png" })).toHaveAttribute(
      "href",
      `/uploads/${SESSION_ID}/${PNG_ID}/view`,
    );
    fireEvent.error(audio);
    const fallback = screen.getByRole("link", { name: "Voice instruction" });
    expect(fallback.closest("ol")).toBeNull();
    expect(fallback).toHaveAttribute("href", `/uploads/${SESSION_ID}/${AUDIO_ID}/view`);

    const standalone = render(
      <MessageItem
        item={userMessage(formatVoiceInstructionMessage(RECORDING, []))}
        sessionId={SESSION_ID}
      />,
    );
    expect(standalone.container.querySelector(".voice-recording audio")).toHaveAttribute(
      "src",
      `/uploads/${SESSION_ID}/${AUDIO_ID}?inline=1`,
    );
    expect(standalone.container.querySelector("ol.message-uploads")).toBeNull();
  });

  it("prefixes URLs under multi-node routes and resets thumbnail errors when upload changes", () => {
    window.history.replaceState(null, "", `/nodes/node-a/sessions/${SESSION_ID}`);
    try {
      const firstLine = formatUploadLine(1, {
        path: `/tmp/uploads/${SESSION_ID}/${PNG_ID}.png`,
        filename: "first.png",
        type: "image/png",
      });
      const secondLine = formatUploadLine(1, {
        path: `/tmp/uploads/${SESSION_ID}/${PDF_ID}.png`,
        filename: "second.png",
        type: "image/png",
      });
      const view = render(<MessageItem item={userMessage(firstLine)} sessionId={SESSION_ID} />);
      expect(screen.getByRole("link", { name: "first.png" })).toHaveAttribute(
        "href",
        `/nodes/node-a/uploads/${SESSION_ID}/${PNG_ID}/view`,
      );
      const firstImg = screen.getByRole("img", { name: "first.png" });
      expect(firstImg).toHaveAttribute(
        "src",
        `/nodes/node-a/uploads/${SESSION_ID}/${PNG_ID}/thumbnail`,
      );
      fireEvent.error(firstImg);
      expect(screen.queryByRole("img")).not.toBeInTheDocument();

      view.rerender(<MessageItem item={userMessage(secondLine)} sessionId={SESSION_ID} />);
      expect(screen.getByRole("img", { name: "second.png" })).toHaveAttribute(
        "src",
        `/nodes/node-a/uploads/${SESSION_ID}/${PDF_ID}/thumbnail`,
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});
