// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { api, ApiClientError } from "../../src/client/api/client";
import { SessionInteraction } from "../../src/client/components/SessionInteraction";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";
import { openComposer } from "./interaction-region.fixtures";
import { mockAudioRecorder } from "./mock-audio-recorder";

vi.mock("../../src/client/api/terminal-preview", () => ({
  connectTerminalPreview: () => () => {},
}));
it.each(["message_not_submitted", "interaction_failed"])(
  "retains drafts and attachments on %s and only expands for unsubmitted messages",
  async (code) => {
    vi.spyOn(api, "sendMessage").mockRejectedValue(new ApiClientError(409, code, "send failed"));
    vi.spyOn(api, "upload").mockResolvedValue({
      path: "/tmp/report.txt",
      filename: "report.txt",
      size: 6,
      type: "text/plain",
      id: "report",
      sessionId: "session-a",
      uploadedAt: "now",
    });
    const dismiss = vi.fn();
    const optimistic = vi.fn(() => dismiss);
    render(
      <SessionDraftProvider>
        <SessionInteraction sessionId="session-a" onMessagePreview={optimistic} />
      </SessionDraftProvider>,
    );
    const composer = openComposer();
    fireEvent.change(composer, { target: { value: "draft" } });
    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [new File(["report"], "report.txt")] },
    });
    await screen.findByRole("button", { name: "Remove report.txt" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(composer).toHaveValue("draft");
    expect(screen.getByRole("button", { name: "Remove report.txt" })).toBeEnabled();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute(
      "aria-expanded",
      String(code === "message_not_submitted"),
    );
  },
);

it.each(["message", "keys", "interrupt"] as const)(
  "blocks concurrent actions during %s and disables controls while management is busy",
  async (operation) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sendMessage = vi.spyOn(api, "sendMessage").mockReturnValue(pending);
    const sendKeys = vi.spyOn(api, "sendKeys").mockReturnValue(pending);
    vi.spyOn(api, "upload").mockResolvedValue({
      path: "/tmp/report.txt",
      filename: "report.txt",
      size: 6,
      type: "text/plain",
      id: "report",
      sessionId: "session-a",
      uploadedAt: "now",
    });
    const { rerender } = render(
      <SessionDraftProvider>
        <SessionInteraction sessionId="session-a" />
      </SessionDraftProvider>,
    );
    const composer = openComposer();
    fireEvent.change(composer, { target: { value: "draft" } });
    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [new File(["report"], "report.txt")] },
    });
    const remove = await screen.findByRole("button", { name: "Remove report.txt" });
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    const send = screen.getByRole("button", { name: "Send" });
    const interrupt = screen.getByRole("button", { name: "Interrupt" });
    const up = screen.getByRole("button", { name: "Up" });
    fireEvent.click({ message: send, keys: up, interrupt }[operation]);
    const initialKeyWrites = operation === "keys" || operation === "interrupt" ? 1 : 0;
    for (const button of [send, interrupt, up]) {
      expect(button).toHaveAttribute("aria-disabled", "false");
      fireEvent.click(button);
    }
    expect(remove).toBeEnabled();
    fireEvent.click(remove);
    expect(screen.getByRole("button", { name: "Remove report.txt" })).toBe(remove);
    fireEvent.keyDown(up.closest(".terminal-preview-body")!, { key: "ArrowDown" });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(sendMessage).toHaveBeenCalledTimes(operation === "message" ? 1 : 0);
    expect(sendKeys).toHaveBeenCalledTimes(initialKeyWrites);
    expect(composer).toBeEnabled();
    rerender(
      <SessionDraftProvider>
        <SessionInteraction sessionId="session-a" managementBusy />
      </SessionDraftProvider>,
    );
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(interrupt).toHaveAttribute("aria-disabled", "true");
    rerender(
      <SessionDraftProvider>
        <SessionInteraction sessionId="session-a" />
      </SessionDraftProvider>,
    );
    await act(async () => finish());
    if (operation !== "message") {
      expect(remove).toBeEnabled();
      fireEvent.click(remove);
      expect(screen.queryByRole("button", { name: "Remove report.txt" })).not.toBeInTheDocument();
    }
    fireEvent.click(up);
    expect(sendKeys).toHaveBeenCalledTimes(initialKeyWrites + 1);
  },
);

function expectFocusedTerminal() {
  const toggle = screen.getByRole("button", { name: "Terminal" });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toHaveFocus();
}

it("displays context usage without sending a command or opening the terminal", () => {
  const send = vi.spyOn(api, "sendMessage").mockResolvedValue(undefined);
  render(
    <SessionInteraction
      sessionId="context"
      contextWindow={{ currentTokens: 50, maxTokens: 100 }}
    />,
  );
  const indicator = screen.getByRole("img", { name: "Context window: 50 / 100 tokens (50%)" });
  expect(indicator.closest("button")).toBeNull();
  expect(indicator.tabIndex).toBe(-1);
  fireEvent.click(indicator);
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("clears a preview command and focuses the terminal even when delivery fails", async () => {
  vi.spyOn(api, "sendMessage").mockRejectedValue(
    new ApiClientError(409, "message_not_submitted", "failed"),
  );
  render(<SessionInteraction sessionId="commands" />);
  const composer = openComposer();
  composer.focus();
  fireEvent.change(composer, { target: { value: "/status" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
  expect(composer).toHaveValue("");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expectFocusedTerminal();
});

it("keeps voice instruction send failures inside the recorder dialog without setting composer errors", async () => {
  const sendMessage = vi
    .spyOn(api, "sendMessage")
    .mockRejectedValueOnce(new ApiClientError(502, "interaction_failed", "send failed"));
  const upload = vi.spyOn(api, "upload").mockResolvedValue({
    path: "/tmp/voice.weba",
    filename: "voice.weba",
    size: 5,
    type: "audio/webm",
    id: "voice",
    sessionId: "voice-session",
    uploadedAt: "now",
  });
  mockAudioRecorder();
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:voice"),
    revokeObjectURL: vi.fn(),
  });
  render(
    <SessionDraftProvider>
      <SessionInteraction sessionId="voice-session" />
    </SessionDraftProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Voice instruction" }));
  const dialog = await screen.findByRole("dialog", { name: "Voice instruction" });
  await act(async () => {
    fireEvent.click(await within(dialog).findByRole("button", { name: "Send" }));
  });
  expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
  expect(document.querySelector(".interaction-error")).not.toBeInTheDocument();
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(upload).toHaveBeenCalledTimes(1);
});
