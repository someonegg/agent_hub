import { type ComponentProps, type ReactNode, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InteractionResponse } from "../../src/shared/api-contract";
import type { UploadAttachment } from "../../src/shared/uploads";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";
import { setSessionComposerExpanded } from "../../src/client/state/composer-preferences";
import { updatePreferences } from "../../src/client/state/preferences";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";

// @vitest-environment jsdom

beforeEach(() => {
  updatePreferences({ enterToSend: false });
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:preview"),
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
});

function interaction(state: "unbound" | "disconnected" | "connected"): InteractionResponse {
  return {
    supported: true,
    activity: null,
    supersededBySessionId: null,
    attachCommand: null,
    state,
  };
}

function props(value: InteractionResponse | null) {
  return {
    sessionId: "session-a",
    interaction: value,
    actionsDisabled: false,
    error: null,
    onDismissError: vi.fn(),
    onExpandPreview: vi.fn(),
    onSendMessage: vi.fn().mockResolvedValue(undefined),
    onSendKeys: vi.fn().mockResolvedValue(undefined),
    preview: null,
    previewBusy: false,
    previewStopped: false,
    onRetryPreview: vi.fn(),
    previewError: null,
    onTogglePreview: vi.fn(),
  };
}

function StatefulInteractionRegion(
  properties: Omit<ComponentProps<typeof InteractionRegion>, "previewExpanded">,
) {
  const [expanded, setExpanded] = useState(properties.preview !== null);
  return (
    <InteractionRegion
      {...properties}
      previewExpanded={expanded}
      onExpandPreview={() => {
        properties.onExpandPreview();
        setExpanded(true);
      }}
      onTogglePreview={() => {
        properties.onTogglePreview();
        setExpanded((value) => !value);
      }}
    />
  );
}

describe("interaction region", () => {
  it("preserves focus and timeline scroll on manual and automatic expansion, including before output arrives", async () => {
    const handlers = props(interaction("connected"));
    const user = userEvent.setup();
    const { container } = render(
      <>
        <div className="message-scroll" />
        <div className="terminal-preview-layer" />
      </>,
    );
    const messageScroll = container.querySelector<HTMLElement>(".message-scroll")!;
    const previewTarget = container.querySelector<HTMLElement>(".terminal-preview-layer")!;
    const scrollTo = vi.fn();
    messageScroll.scrollTo = scrollTo;
    const targetProps = { ...handlers, messageScroll, previewTarget };
    const { rerender } = render(<InteractionRegion {...targetProps} previewExpanded={false} />);
    const toggle = screen.getByRole("button", { name: "Terminal" });
    const composer = screen.getByRole("textbox", { name: "Message to agent" });

    await user.click(composer);
    rerender(<InteractionRegion {...targetProps} previewExpanded />);
    expect(composer).toHaveFocus();
    const previewRegion = screen.getByRole("region", { name: "Terminal" });
    expect(previewTarget).toContainElement(previewRegion);
    expect(messageScroll).not.toContainElement(previewRegion);

    rerender(<InteractionRegion {...targetProps} previewExpanded={false} />);
    await user.click(toggle);
    rerender(<InteractionRegion {...targetProps} previewExpanded />);
    expect(toggle).toHaveFocus();
    const previewBody = document.getElementById(toggle.getAttribute("aria-controls")!);
    previewBody?.focus();
    await user.keyboard("{ArrowUp}");
    expect(handlers.onSendKeys).toHaveBeenCalledWith(["up"]);

    await user.click(composer);
    rerender(
      <InteractionRegion
        {...targetProps}
        previewExpanded
        preview={{
          content: "fresh output",
          truncated: false,
          revision: "r".repeat(43),
          capturedAt: "2026-08-08",
        }}
      />,
    );
    expect(composer).toHaveFocus();
    await new Promise(requestAnimationFrame);
    expect(scrollTo).not.toHaveBeenCalled();

    await user.click(toggle);
    rerender(<InteractionRegion {...targetProps} previewExpanded={false} />);
    expect(toggle).toHaveFocus();
  });

  it("retains the region and draft through every unavailable state", () => {
    const handlers = props(interaction("connected"));
    const view = render(<StatefulInteractionRegion {...handlers} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message to agent" }), {
      target: { value: "draft" },
    });
    const states: Array<InteractionResponse | null> = [
      interaction("disconnected"),
      {
        supported: true,
        activity: null,
        supersededBySessionId: null,
        state: "unknown",
        attachCommand: null,
      },
      interaction("unbound"),
      null,
      { supported: false, attachCommand: null },
    ];
    for (const state of states) {
      view.rerender(<StatefulInteractionRegion {...handlers} interaction={state} />);
      expect(screen.getByRole("region", { name: "Session interaction" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "Terminal" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Message Input" })).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Terminal" })).not.toBeInTheDocument();
    }
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    view.rerender(<StatefulInteractionRegion {...handlers} />);
    expect(screen.getByRole("textbox", { name: "Message to agent" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Message to agent" })).toHaveValue("draft");
  });

  it("dispatches interaction controls and keeps the composer editable while actions are busy", async () => {
    const handlers = props(interaction("connected"));
    const user = userEvent.setup();
    const { rerender } = render(<StatefulInteractionRegion {...handlers} />);
    expect(screen.getByRole("textbox")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Interrupt" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" }).parentElement).toHaveClass(
      "interaction-primary-actions",
    );
    expect(screen.queryByRole("button", { name: "Esc" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terminal" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Terminal" }));
    expect(screen.getByRole("button", { name: "Interrupt" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Interrupt" }));
    expect(screen.getByRole("button", { name: "Interrupt" })).toHaveFocus();
    expect(handlers.onSendKeys).toHaveBeenNthCalledWith(1, ["interrupt"]);
    expect(handlers.onSendKeys).toHaveBeenCalledTimes(1);

    await user.type(screen.getByRole("textbox"), "draft");
    const interrupt = screen.getByRole("button", { name: "Interrupt" });
    interrupt.focus();
    handlers.onSendKeys.mockClear();
    handlers.onSendMessage.mockClear();
    handlers.onExpandPreview.mockClear();
    rerender(<StatefulInteractionRegion {...handlers} actionsDisabled />);

    expect(screen.getByRole("textbox")).toBeEnabled();
    expect(screen.getByRole("textbox")).toHaveValue("draft");
    expect(interrupt).toHaveFocus();
    expect(interrupt).toBeEnabled();
    expect(interrupt).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Terminal" })).not.toHaveAttribute("aria-disabled");
    await user.click(interrupt);
    expect(handlers.onSendKeys).not.toHaveBeenCalled();
    expect(handlers.onSendMessage).not.toHaveBeenCalled();

    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeEnabled();
    expect(send).toHaveAttribute("aria-disabled", "true");
    await user.click(send);
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    expect(handlers.onExpandPreview).not.toHaveBeenCalled();
  });

  it("sends the six terminal keys from the rectangular terminal keypad", async () => {
    const handlers = {
      ...props(interaction("connected")),
      preview: {
        content: "output",
        truncated: false,
        revision: "r".repeat(43),
        capturedAt: "2026-08-08T12:00:00.000Z",
      },
    };
    const user = userEvent.setup();
    const { rerender } = render(<StatefulInteractionRegion {...handlers} />);
    const keypad = screen.getByRole("group", { name: "Terminal controls" });
    expect(keypad).toBeInTheDocument();
    expect([...keypad.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Enter",
      "↑",
      "BTab",
      "←",
      "↓",
      "→",
    ]);

    screen.getByLabelText("Terminal content").focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Message Input" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Scroll to bottom" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveFocus();

    for (const name of ["Enter", "Up", "BTab", "Left", "Down", "Right"]) {
      await user.click(screen.getByRole("button", { name }));
    }
    expect(handlers.onSendKeys.mock.calls).toEqual([
      [["enter"]],
      [["up"]],
      [["BTab"]],
      [["left"]],
      [["down"]],
      [["right"]],
    ]);

    rerender(<StatefulInteractionRegion {...handlers} actionsDisabled />);
    handlers.onSendKeys.mockClear();
    handlers.onExpandPreview.mockClear();
    for (const name of ["Enter", "Up", "BTab", "Left", "Down", "Right"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("aria-disabled", "true");
      await user.click(button);
    }
    expect(handlers.onSendKeys).not.toHaveBeenCalled();
    expect(handlers.onExpandPreview).not.toHaveBeenCalled();
  });
});

it("sends slash commands with matching preview expansion and preserves composer focus", async () => {
  const cases = [
    ["/plan", true],
    [" /plan", false],
  ] as const;
  for (const [message, expands] of cases) {
    try {
      const user = userEvent.setup();
      const handlers = props(interaction("connected"));
      render(<StatefulInteractionRegion {...handlers} />);
      const textarea = screen.getByRole("textbox");
      const toggle = screen.getByRole("button", { name: "Terminal" });
      textarea.focus();
      fireEvent.change(textarea, { target: { value: message } });
      await act(async () => fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true }));
      expect(handlers.onSendMessage).toHaveBeenCalledWith(message);
      expect(toggle).toHaveAttribute("aria-expanded", String(expands));
      expect(handlers.onExpandPreview).toHaveBeenCalledTimes(expands ? 1 : 0);
      expect(textarea).toHaveFocus();
      if (expands) {
        document.getElementById(toggle.getAttribute("aria-controls")!)!.focus();
        await user.keyboard("{ArrowDown}");
        expect(handlers.onSendKeys).toHaveBeenCalledWith(["down"]);
        await user.click(toggle);
        await user.click(toggle);
        expect(toggle).toHaveFocus();
      }
    } finally {
      cleanup();
      sessionStorage.clear();
    }
  }
});

it("keeps an expanded preview open and preserves edits made during delivery", async () => {
  let resolve!: () => void;
  const handlers = props(interaction("connected"));
  handlers.onSendMessage.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  const view = render(<StatefulInteractionRegion {...handlers} />);
  const toggle = screen.getByRole("button", { name: "Terminal" });
  fireEvent.click(toggle);
  const textarea = screen.getByRole("textbox");
  textarea.focus();
  fireEvent.change(textarea, { target: { value: "/plan" } });
  fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
  view.rerender(<StatefulInteractionRegion {...handlers} actionsDisabled />);
  expect(textarea).toBeEnabled();
  expect(textarea).toHaveFocus();
  fireEvent.change(textarea, { target: { value: "下一条消息" } });
  fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
  expect(handlers.onSendMessage).toHaveBeenCalledExactlyOnceWith("/plan");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await act(async () => resolve());
  expect(textarea).toHaveValue("下一条消息");
  expect(textarea).toHaveFocus();
  expect(handlers.onExpandPreview).not.toHaveBeenCalled();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

it("shows takeover beside the status, preserves drafts, and navigates to the replacement", () => {
  const handlers = props(interaction("connected"));
  const onNavigate = vi.fn();
  const view = render(<StatefulInteractionRegion {...handlers} onNavigate={onNavigate} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft" } });
  view.rerender(
    <StatefulInteractionRegion
      {...handlers}
      onNavigate={onNavigate}
      interaction={{
        supported: true,
        activity: null,
        state: "superseded",
        supersededBySessionId: "replacement",
        attachCommand: null,
      }}
    />,
  );
  const status = screen.getByText("Superseded");
  expect(
    screen.queryByText("This pane is bound to another session. Your draft is preserved."),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(/Connection unavailable/)).not.toBeInTheDocument();
  const link = screen.getByRole("link", { name: "Go to bound session" });
  expect(link.parentElement).toBe(status.parentElement);
  expect(link).toHaveAttribute("href", "/app/sessions/replacement");
  fireEvent.click(link);
  expect(onNavigate).toHaveBeenCalledWith("replacement");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  for (const name of ["Send", "BTab"])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  view.rerender(<StatefulInteractionRegion {...props(interaction("connected"))} />);
  expect(screen.getByRole("textbox")).toHaveValue("draft");
});

it("shows the takeover even on first load, with no link when its session is missing", () => {
  render(
    <StatefulInteractionRegion
      {...props({
        supported: true,
        activity: null,
        state: "superseded",
        supersededBySessionId: null,
        attachCommand: null,
      })}
    />,
  );
  expect(screen.getByText("Superseded")).toBeVisible();
  expect(screen.getByText("Replacement session unavailable")).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("collapses the preview with its close button even while busy and restores toggle focus", () => {
  const handlers = props(interaction("connected"));
  render(<InteractionRegion {...handlers} previewExpanded actionsDisabled />);
  const body = screen.getByRole("group", { name: "Terminal controls" }).parentElement!;
  body.focus();
  fireEvent.click(screen.getByRole("button", { name: "Collapse terminal" }));
  expect(handlers.onTogglePreview).toHaveBeenCalledExactlyOnceWith();
  expect(handlers.onSendKeys).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Terminal" })).toHaveFocus();
});

it("ignores composer Escape while preserving preview, focus and draft", async () => {
  const handlers = props(interaction("connected"));
  const user = userEvent.setup();
  render(
    <StatefulInteractionRegion
      {...handlers}
      preview={{ revision: "1", content: "output", capturedAt: "now", truncated: false }}
    />,
  );
  const input = screen.getByRole("textbox");
  await user.click(input);
  await user.type(input, "unfinished draft");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute("aria-expanded", "true");
  expect(input).toHaveFocus();
  expect(input).toHaveValue("unfinished draft");
  expect(handlers.onTogglePreview).not.toHaveBeenCalled();
  expect(handlers.onSendKeys).not.toHaveBeenCalled();
  expect(handlers.onSendMessage).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(handlers.onTogglePreview).not.toHaveBeenCalled();
});

it("sends interrupt from Escape in the preview but not while actions are disabled", () => {
  const handlers = props(interaction("connected"));
  const view = render(<InteractionRegion {...handlers} previewExpanded />);
  const body = screen.getByRole("group", { name: "Terminal controls" }).parentElement!;
  expect(fireEvent.keyDown(body, { key: "Escape" })).toBe(false);
  expect(handlers.onSendKeys).toHaveBeenCalledExactlyOnceWith(["interrupt"]);
  view.rerender(<InteractionRegion {...handlers} previewExpanded actionsDisabled />);
  expect(fireEvent.keyDown(body, { key: "Escape" })).toBe(false);
  expect(handlers.onSendKeys).toHaveBeenCalledTimes(1);
  expect(handlers.onTogglePreview).not.toHaveBeenCalled();
});

it("preserves editing and unrelated keyboard actions and blocks sends while busy or folded", () => {
  const handlers = props(interaction("connected"));
  const view = render(<InteractionRegion {...handlers} previewExpanded />);
  const body = screen.getByRole("group", { name: "Terminal controls" }).parentElement!;
  for (const modifier of ["shiftKey", "ctrlKey", "altKey", "metaKey", "isComposing"]) {
    for (const key of ["Enter", "Escape", "0", "9"]) {
      expect(fireEvent.keyDown(body, { key, [modifier]: true })).toBe(true);
    }
  }
  for (const key of ["Enter", "Escape", "0", "9"]) {
    expect(fireEvent.keyDown(body, { key, keyCode: 229 })).toBe(true);
  }
  expect(fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowUp" })).toBe(true);
  expect(
    fireEvent.keyDown(screen.getByRole("button", { name: "Terminal" }), { key: "Enter" }),
  ).toBe(true);
  expect(fireEvent.keyDown(screen.getByRole("textbox"), { key: "1" })).toBe(true);
  expect(handlers.onSendKeys).not.toHaveBeenCalled();
  fireEvent.click(body);
  expect(body).toHaveFocus();
  view.rerender(<InteractionRegion {...handlers} actionsDisabled previewExpanded />);
  expect(fireEvent.keyDown(body, { key: "Enter" })).toBe(false);
  expect(fireEvent.keyDown(body, { key: "Escape" })).toBe(false);
  expect(fireEvent.keyDown(body, { key: "1" })).toBe(false);
  expect(handlers.onSendKeys).not.toHaveBeenCalled();
  view.rerender(
    <InteractionRegion {...handlers} previewExpanded interaction={interaction("disconnected")} />,
  );
  fireEvent.keyDown(body, { key: "Enter" });
  expect(handlers.onSendKeys).not.toHaveBeenCalled();
  view.rerender(<InteractionRegion {...handlers} previewExpanded={false} />);
  expect(screen.queryByRole("group", { name: "Terminal controls" })).toBeNull();
});

describe("composer uploads", () => {
  it("keeps files outside the text and sends paths in order before the original text", async () => {
    const { api } = await import("../../src/client/api/client");
    let finish!: (value: UploadAttachment) => void;
    const upload = vi
      .spyOn(api, "upload")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(uploadResult("/tmp/two.txt"));
    const handlers = props(interaction("connected"));
    render(<StatefulInteractionRegion {...handlers} />);
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "before replace after" } });
    input.setSelectionRange(7, 14);
    fireEvent.paste(input, {
      clipboardData: { files: [new File(["one"], "one.png"), new File(["two"], "two.txt")] },
    });
    expect(input).toBeEnabled();
    for (const name of ["Send"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("aria-disabled", "true");
      button.focus();
      fireEvent.click(button);
      expect(button).toHaveFocus();
    }
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    for (const name of ["Interrupt", "Enter", "Up", "BTab", "Left", "Down", "Right"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("aria-disabled", "false");
      fireEvent.click(button);
    }
    const previewBody = screen.getByRole("group", { name: "Terminal controls" }).parentElement!;
    for (const key of ["Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"])
      fireEvent.keyDown(previewBody, { key });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    expect(handlers.onSendKeys).toHaveBeenCalledTimes(12);
    expect(screen.getByText("Uploading 1/2…")).toBeInTheDocument();
    await act(async () => finish(uploadResult("/tmp/space dir/one.png")));
    expect(input.value).toBe("before replace after");
    expect(screen.getByText("one.png")).toBeInTheDocument();
    expect(screen.getByText("two.txt")).toBeInTheDocument();
    expect(input).toBeEnabled();
    await vi.waitFor(() => expect(input).toHaveFocus());
    expect(input.selectionStart).toBe(7);
    expect(input.selectionEnd).toBe(14);
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(handlers.onSendMessage).toHaveBeenCalledWith(
        '1. "/tmp/space dir/one.png" (upload: "one.png", image/png)\n2. /tmp/two.txt (upload: "two.txt", text/plain)\n\nbefore replace after',
      ),
    );
    await vi.waitFor(() => expect(screen.queryByText("two.txt")).not.toBeInTheDocument());
    upload.mockRestore();
  });

  it("keeps successful paths after failure and stops the batch", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi
      .spyOn(api, "upload")
      .mockResolvedValueOnce(uploadResult("/tmp/one.txt"))
      .mockRejectedValueOnce(new Error("Disk full"));
    render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
    const input = screen.getByRole("textbox");
    fireEvent.drop(input, {
      dataTransfer: { files: [1, 2, 3].map((n) => new File(["x"], `${n}.txt`)), items: [] },
    });
    await screen.findByText("Disk full");
    expect(input).toHaveValue("");
    expect(screen.getByText("1.txt")).toBeInTheDocument();
    expect(input).toBeEnabled();
    expect(upload).toHaveBeenCalledTimes(2);
    upload.mockRestore();
  });

  it("aborts on unmount and ignores late responses", async () => {
    const { api } = await import("../../src/client/api/client");
    let finish!: (value: UploadAttachment) => void;
    const upload = vi.spyOn(api, "upload").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
    fireEvent.paste(screen.getByRole("textbox"), {
      clipboardData: { files: [new File(["x"], "a.txt")] },
    });
    const signal = upload.mock.calls[0]![1];
    view.unmount();
    expect(signal.aborted).toBe(true);
    render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
    await act(async () => finish(uploadResult("/tmp/old.txt")));
    expect(screen.getByRole("textbox")).toHaveValue("");
    upload.mockRestore();
  });

  it("leaves ordinary text paste alone and rejects oversized files and folders before uploading", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload");
    try {
      render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
      const input = screen.getByRole("textbox");
      expect(
        fireEvent.paste(input, { clipboardData: { files: [], getData: () => "/local/file.txt" } }),
      ).toBe(true);
      const file = new File(["x"], "large.txt");
      Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 + 1 });
      fireEvent.paste(input, { clipboardData: { files: [file] } });
      expect(await screen.findByText("Files must be at most 20 MiB")).toBeInTheDocument();
      expect(upload).not.toHaveBeenCalled();
      expect(input).toBeEnabled();

      fireEvent.drop(input, {
        dataTransfer: {
          files: [],
          items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) }],
        },
      });
      expect(await screen.findByText("Folders are not supported")).toBeInTheDocument();
      expect(upload).not.toHaveBeenCalled();
    } finally {
      upload.mockRestore();
    }
  });
});

it("adds a MIME extension to clipboard images and refuses new uploads while busy", async () => {
  const { api } = await import("../../src/client/api/client");
  let finish!: (value: UploadAttachment) => void;
  const upload = vi.spyOn(api, "upload").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
  const input = screen.getByRole("textbox");
  const clipboard = {
    clipboardData: { files: [new File(["pixels"], "clipboard", { type: "image/png" })] },
  };
  fireEvent.paste(input, clipboard);
  expect(upload.mock.calls[0]![0].name).toBe("clipboard.png");
  fireEvent.paste(input, clipboard);
  expect(upload).toHaveBeenCalledTimes(1);
  await act(async () => finish(uploadResult("/tmp/image.png")));
  upload.mockRestore();
});

describe("image attachments", () => {
  it("navigates the menu, dismisses it and restores focus", async () => {
    const user = userEvent.setup();
    render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
    const trigger = screen.getByRole("button", { name: "Attach files" });
    await user.click(trigger);
    expect(screen.queryByRole("menuitem", { name: "Upload history" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Take photo" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Choose files" })).toHaveFocus();
    await user.keyboard("{Home}{ArrowDown}{End}{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Draft" } });
    await user.click(trigger);
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toHaveFocus();
  });

  it("opens separate camera and gallery inputs and preserves the selection across repeated choices", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi
      .spyOn(api, "upload")
      .mockResolvedValueOnce(uploadResult("/tmp/photo space-1.jpg"))
      .mockResolvedValueOnce(uploadResult("/tmp/photo space-2.jpg"))
      .mockResolvedValueOnce(uploadResult("/tmp/photo space-3.jpg"));
    const user = userEvent.setup();
    const handlers = props(interaction("connected"));
    render(<StatefulInteractionRegion {...handlers} />);
    const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
    const camera = screen.getByLabelText("Take photo") as HTMLInputElement;
    const gallery = screen.getByLabelText("Choose images") as HTMLInputElement;
    const files = screen.getByLabelText("Choose files") as HTMLInputElement;
    expect(files).toHaveAttribute("multiple");
    expect(files).not.toHaveAttribute("accept");
    expect(camera).toHaveAttribute("capture", "environment");
    expect(camera).not.toHaveAttribute("multiple");
    expect(gallery).toHaveAttribute("multiple");
    expect(gallery).not.toHaveAttribute("capture");
    expect(camera).toHaveAttribute("accept", "image/*");
    expect(gallery).toHaveAttribute("accept", "image/*");
    fireEvent.change(composer, { target: { value: "before replace after" } });
    composer.setSelectionRange(7, 14);
    for (const [name, input] of [
      ["Take photo", camera],
      ["Choose images", gallery],
      ["Choose files", files],
    ] as const) {
      const click = vi.spyOn(input, "click");
      await user.click(screen.getByRole("button", { name: "Attach files" }));
      await user.click(screen.getByRole("menuitem", { name }));
      expect(click).toHaveBeenCalledOnce();
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      // A cancelled picker does not change the draft.
      fireEvent.change(input, { target: { files: [] } });
      expect(upload).not.toHaveBeenCalled();
      click.mockRestore();
    }
    const file = new File(["pixels"], "photo", { type: "image/jpeg" });
    await user.upload(gallery, [file, file]);
    await vi.waitFor(() => expect(composer).toBeEnabled());
    expect(composer.value).toBe("before replace after");
    expect(screen.getAllByText("photo")).toHaveLength(2);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[0]![0].name).toBe("photo.jpg");
    expect(gallery.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Attach files" }));
    await user.click(screen.getByRole("menuitem", { name: "Take photo" }));
    await user.upload(camera, file);
    await vi.waitFor(() => expect(composer).toBeEnabled());
    expect(upload).toHaveBeenCalledTimes(3);
    const removeButtons = screen.getAllByRole("button", { name: "Remove photo" });
    expect(removeButtons).toHaveLength(3);
    await user.click(removeButtons[1]!);
    expect(screen.getAllByRole("button", { name: "Remove photo" })).toEqual([
      removeButtons[0],
      removeButtons[2],
    ]);
    expect(screen.getAllByText("photo")).toHaveLength(2);
    expect(composer).toHaveValue("before replace after");
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    upload.mockRestore();
  });

  it("rejects picker returns while busy or disconnected and disables attachments", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload");
    const handlers = props(interaction("connected"));
    const view = render(<StatefulInteractionRegion {...handlers} />);
    const camera = screen.getByLabelText("Take photo");
    view.rerender(<StatefulInteractionRegion {...handlers} actionsDisabled />);
    expect(screen.getByRole("button", { name: "Attach files" })).not.toBeDisabled();
    fireEvent.change(camera, { target: { files: [new File(["x"], "a.jpg")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Session is busy");
    view.rerender(
      <StatefulInteractionRegion {...handlers} interaction={interaction("disconnected")} />,
    );
    fireEvent.change(camera, { target: { files: [new File(["x"], "a.jpg")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Reconnect");
    expect(upload).not.toHaveBeenCalled();
    upload.mockRestore();
  });

  it("shares limits, failures, upload locking and session aborts with other upload sources", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload").mockRejectedValueOnce(new Error("Storage unavailable"));
    const view = render(
      <StatefulInteractionRegion {...props(interaction("connected"))} key="first" />,
    );
    const camera = screen.getByLabelText("Take photo");
    const file = new File(["x"], "a.jpg");
    Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 + 1 });
    fireEvent.change(camera, { target: { files: [file] } });
    expect(screen.getByRole("alert")).toHaveTextContent("20 MiB");
    expect(upload).not.toHaveBeenCalled();
    fireEvent.change(camera, { target: { files: [new File(["x"], "a.jpg")] } });
    await screen.findByText("Storage unavailable");
    let finish!: (result: UploadAttachment) => void;
    upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.change(camera, { target: { files: [new File(["x"], "a.jpg")] } });
    expect(screen.getByRole("button", { name: "Attach files" })).not.toBeDisabled();
    const signal = upload.mock.calls[1]![1];
    view.rerender(<StatefulInteractionRegion {...props(interaction("connected"))} key="second" />);
    expect(signal.aborted).toBe(true);
    await act(async () => finish(uploadResult("/tmp/old.jpg")));
    expect(screen.getByRole("textbox")).toHaveValue("");
    upload.mockRestore();
  });
});

describe("session drafts", () => {
  function session(id: string, handlers = props(interaction("connected"))) {
    return (
      <SessionDraftProvider>
        <StatefulInteractionRegion {...handlers} sessionId={id} key={id} />
      </SessionDraftProvider>
    );
  }

  it("restores independent drafts after session remounts and clears only successful sends", async () => {
    const view = render(session("a"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft a" } });
    view.rerender(session("b"));
    expect(screen.getByRole("textbox")).toHaveValue("");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft b" } });
    view.rerender(session("a"));
    expect(screen.getByRole("textbox")).toHaveValue("draft a");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Send$/ })));
    expect(screen.getByRole("textbox")).toHaveValue("");
    view.rerender(session("b"));
    expect(screen.getByRole("textbox")).toHaveValue("draft b");
    view.rerender(session("a"));
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("handles send completion after switching away with or without new edits", async () => {
    for (const edit of [false, true]) {
      try {
        let finish!: () => void;
        const handlers = props(interaction("connected"));
        handlers.onSendMessage.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        );
        const view = render(session("a", handlers));
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "sent draft" } });
        fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
        view.rerender(session("b"));
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft b" } });
        if (edit) {
          view.rerender(session("a"));
          fireEvent.change(screen.getByRole("textbox"), { target: { value: "new draft" } });
          view.rerender(session("b"));
        }
        await act(async () => finish());
        expect(screen.getByRole("textbox")).toHaveValue("draft b");
        view.rerender(session("a"));
        expect(screen.getByRole("textbox")).toHaveValue(edit ? "new draft" : "");
      } finally {
        cleanup();
        sessionStorage.clear();
      }
    }
  });
});

it("previews, removes and releases image resources, falling back for undecodable images", async () => {
  const { api } = await import("../../src/client/api/client");
  const upload = vi.spyOn(api, "upload").mockResolvedValue(uploadResult("/tmp/photo.png"));
  const view = render(<StatefulInteractionRegion {...props(interaction("connected"))} />);
  fireEvent.change(screen.getByLabelText("Take photo"), {
    target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] },
  });
  const preview = await screen.findByRole("button", { name: "Preview photo.png" });
  fireEvent.click(preview);
  expect(screen.getByRole("dialog")).toHaveAttribute("open");
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByText("Preview unavailable")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Remove photo.png" }));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("aria-disabled", "true");
  view.unmount();
  upload.mockRestore();
});

it("retains attachment drafts across sessions and failed sends, enforces message byte limits, and sends with or without text", async () => {
  const { api } = await import("../../src/client/api/client");
  const { MAX_INTERACTION_MESSAGE_BYTES } = await import("../../src/shared/api-contract");
  const upload = vi.spyOn(api, "upload").mockResolvedValue(uploadResult("/tmp/report.txt"));
  try {
    const handlers = props(interaction("connected"));
    handlers.onSendMessage.mockRejectedValueOnce(new Error("Disconnected"));
    const session = (id: string) => (
      <SessionDraftProvider>
        <StatefulInteractionRegion {...handlers} sessionId={id} key={id} />
      </SessionDraftProvider>
    );
    const view = render(session("a"));
    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [new File(["report"], "report.txt")] },
    });
    await screen.findByRole("button", { name: "Remove report.txt" });
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    view.rerender(session("b"));
    expect(screen.queryByRole("button", { name: "Remove report.txt" })).not.toBeInTheDocument();
    view.rerender(session("a"));
    expect(screen.getByRole("button", { name: "Remove report.txt" })).toBeEnabled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(screen.getByRole("button", { name: "Remove report.txt" })).toBeEnabled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(handlers.onSendMessage).toHaveBeenLastCalledWith(
      '1. /tmp/report.txt (upload: "report.txt", text/plain)',
    );
    expect(screen.queryByRole("button", { name: "Remove report.txt" })).not.toBeInTheDocument();

    cleanup();
    sessionStorage.clear();

    const limitHandlers = props(interaction("connected"));
    render(<StatefulInteractionRegion {...limitHandlers} />);
    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [new File(["x"], "report.txt")] },
    });
    await screen.findByRole("button", { name: "Remove report.txt" });
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "a".repeat(MAX_INTERACTION_MESSAGE_BYTES) },
    });
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeEnabled();
    expect(send).toHaveAttribute("aria-disabled", "true");
    await act(async () => fireEvent.click(send));
    expect(limitHandlers.onSendMessage).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/help" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(limitHandlers.onSendMessage).toHaveBeenCalledWith(
      '1. /tmp/report.txt (upload: "report.txt", text/plain)\n\n/help',
    );
  } finally {
    upload.mockRestore();
  }
});

function uploadResult(path: string): UploadAttachment {
  return {
    path,
    id: path,
    sessionId: "test-session",
    filename: path.split("/").at(-1)!,
    size: 1,
    type: path.endsWith(".txt") ? "text/plain" : "image/png",
    uploadedAt: "2026-01-01T00:00:00.000Z",
  };
}

it("preserves drafts and expanded preview across language changes and independent composer collapse", async () => {
  updatePreferences({ language: "en" });
  const callbacks = props(interaction("connected"));
  render(
    <SessionDraftProvider>
      <StatefulInteractionRegion {...callbacks} />
    </SessionDraftProvider>,
  );
  const composer = screen.getByRole("textbox", { name: "Message to agent" });
  fireEvent.change(composer, { target: { value: "Keep this draft /original/path" } });
  fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
  try {
    act(() => updatePreferences({ language: "zh-CN" }));
    expect(screen.getByRole("textbox", { name: "发送给智能体的消息" })).toBe(composer);
    expect(composer).toHaveValue("Keep this draft /original/path");
    expect(screen.getByRole("button", { name: "终端" })).toHaveAttribute("aria-expanded", "true");
    expect(callbacks.onSendMessage).not.toHaveBeenCalled();
  } finally {
    act(() => updatePreferences({ language: "en" }));
    cleanup();
    sessionStorage.clear();
  }

  const user = userEvent.setup();
  render(<InteractionRegion {...props(interaction("connected"))} previewExpanded />);
  await user.type(screen.getByRole("textbox"), "draft survives");
  await user.click(screen.getByRole("button", { name: "Message Input" }));
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "Message Input" }));
  expect(screen.getByRole("textbox")).toHaveValue("draft survives");
  expect(screen.getByRole("textbox")).toHaveFocus();
});

it("keeps idle and working status visible and independent from the terminal preview toggle", async () => {
  for (const activity of ["idle", "working"] as const) {
    try {
      const user = userEvent.setup();
      const handlers = props({ ...interaction("connected"), activity } as InteractionResponse);
      render(<StatefulInteractionRegion {...handlers} />);
      const toggle = screen.getByRole("button", { name: "Terminal" });
      const status = screen.getByText(activity === "idle" ? "Idle" : "Working");
      expect(status).toBeVisible();
      expect(toggle).not.toContainElement(status);
      const expanded = toggle.getAttribute("aria-expanded");
      await user.click(status);
      expect(toggle).toHaveAttribute("aria-expanded", expanded);
      expect(handlers.onTogglePreview).not.toHaveBeenCalled();
      await user.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", String(expanded !== "true"));
      expect(status).toBeVisible();
      expect(toggle).toHaveFocus();
    } finally {
      cleanup();
    }
  }
});

// Supported and unsupported connections exercise the two error-composition paths.
it("preserves unbound and unavailable connection reasons alongside old operation errors", () => {
  for (const state of ["unbound", "unavailable"] as const) {
    try {
      const value: InteractionResponse =
        state === "unavailable"
          ? { supported: false, attachCommand: null }
          : {
              supported: true,
              state,
              activity: null,
              supersededBySessionId: null,
              attachCommand: null,
            };
      render(
        <InteractionRegion
          {...props(value)}
          error="old send failure"
          previewError="old stream failure"
          previewExpanded
        />,
      );
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Terminal" })).not.toBeInTheDocument();
      expect(screen.queryByText("Error")).not.toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("old send failure");
      expect(screen.queryByText("old stream failure")).not.toBeInTheDocument();
      expect(document.querySelector(".interaction-status-warning")).toHaveTextContent(
        {
          unbound: "Unbound",
          unavailable: "Unavailable",
        }[state],
      );
    } finally {
      cleanup();
    }
  }
});

describe("composer entry state", () => {
  function session(id: string, long = false, ready = true) {
    return (
      <SessionDraftProvider>
        <InteractionRegion
          {...props(interaction("connected"))}
          key={id}
          sessionId={id}
          previewExpanded={false}
          messagesReady={ready}
          hasMoreMessages={long}
        />
      </SessionDraftProvider>
    );
  }

  it("persists manual choices across provider replacement without saving drafts and applies resumed expansion", () => {
    const view = render(session("persisted"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "memory only" } });
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    view.unmount();
    expect(sessionStorage.getItem("ahub.browser-state.v1")).not.toContain("memory only");
    render(session("persisted"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    expect(screen.getByRole("textbox")).toHaveValue("");

    cleanup();
    sessionStorage.clear();

    const resumed = render(session("resumed", true));
    const toggle = screen.getByRole("button", { name: "Message Input" });
    // Save an explicit collapsed choice.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    toggle.focus();
    act(() => setSessionComposerExpanded("resumed", true));
    expect(screen.getByRole("textbox")).toBeVisible();
    expect(screen.getByRole("textbox")).not.toHaveFocus();
    resumed.unmount();
    render(session("resumed", true));
    expect(screen.getByRole("textbox")).toBeVisible();
  });

  it("resolves automatic defaults, explicit choices, message readiness, and unsent drafts", () => {
    const shortView = render(session("short"));
    expect(screen.getByRole("textbox")).not.toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    shortView.rerender(session("other"));
    expect(screen.getByRole("textbox")).toBeVisible();
    shortView.rerender(session("short"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    expect(screen.getByRole("textbox")).toHaveFocus();
    shortView.rerender(session("other"));
    shortView.rerender(session("short", true));
    expect(screen.getByRole("textbox")).toBeVisible();
    expect(screen.getByRole("textbox")).not.toHaveFocus();

    cleanup();
    sessionStorage.clear();

    const automaticView = render(session("automatic"));
    expect(screen.getByRole("textbox")).toBeVisible();
    automaticView.rerender(session("other"));
    automaticView.rerender(session("automatic", true));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    cleanup();
    sessionStorage.clear();

    const longView = render(session("long", false, false));
    longView.rerender(session("long", true));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    longView.rerender(session("long", false));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    longView.rerender(session("other"));
    longView.rerender(session("long", true));
    expect(screen.getByRole("textbox")).toBeVisible();

    cleanup();
    sessionStorage.clear();

    const draftView = render(session("draft"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "unsent" } });
    fireEvent.click(screen.getByRole("button", { name: "Message Input" }));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    draftView.rerender(session("other"));
    draftView.rerender(session("draft", true));
    expect(screen.getByRole("textbox")).toHaveValue("unsent");
    expect(screen.getByRole("textbox")).not.toHaveFocus();
  });

  it("bases automatic expansion on rendered message height rather than message count or scroll overflow", () => {
    let clientHeight = 400;
    let timelineBottom = 800;
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockImplementation(() => clientHeight);
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(400);
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return {
          top: 0,
          bottom: this.classList.contains("timeline") ? timelineBottom : clientHeight,
        } as DOMRect;
      });
    const renderComposer = (messages: ReactNode, previewExpanded = false) => {
      const messageScroll = render(<div className="message-scroll">{messages}</div>).container
        .firstElementChild as HTMLElement;
      return render(
        <InteractionRegion
          {...props(interaction("connected"))}
          messageScroll={messageScroll}
          previewExpanded={previewExpanded}
        />,
      );
    };
    try {
      const tallView = renderComposer(
        <ol className="timeline">
          <li>A single long message</li>
        </ol>,
      );
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      tallView.unmount();

      clientHeight = 200;
      timelineBottom = 180;
      const fittingView = renderComposer(
        <ol className="timeline">
          <li>Short message</li>
        </ol>,
        true,
      );
      expect(screen.getByRole("textbox")).toBeVisible();
      fittingView.unmount();

      renderComposer(<p>This session has no messages yet.</p>);
      expect(screen.getByRole("textbox")).toBeVisible();
    } finally {
      height.mockRestore();
      scrollHeight.mockRestore();
      bounds.mockRestore();
    }
  });
});
