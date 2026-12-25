import { type ComponentProps, type ReactNode, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InteractionActivity } from "../../src/shared/api-contract";
import type { UploadAttachment } from "../../src/shared/uploads";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";
import { setSessionComposerExpanded } from "../../src/client/state/composer-preferences";
import { updatePreferences } from "../../src/client/state/preferences";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";
import { mockAudioRecorder } from "./mock-audio-recorder";

// @vitest-environment jsdom

beforeEach(() => {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:preview"),
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    this.setAttribute("open", "");
  });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    this.removeAttribute("open");
  });
});

function props(activity: InteractionActivity = null) {
  return {
    sessionId: "session-a",
    activity,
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

function getPreviewBody(toggle = screen.getByRole("button", { name: "Terminal" })) {
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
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
    const handlers = props();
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
    getPreviewBody(toggle).focus();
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

  it("dispatches interaction controls and keeps the composer editable while actions are busy", async () => {
    const handlers = props();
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
    expect(getPreviewBody()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(handlers.onSendKeys.mock.calls).toEqual([[["interrupt"]], [["enter"]]]);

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
      ...props(),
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
      "Space",
      "←",
      "↓",
      "→",
    ]);

    screen.getByLabelText("Terminal content").focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Input" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveFocus();

    const controlNames = ["Enter", "Up", "Space", "Left", "Down", "Right"];
    const body = getPreviewBody();
    for (const name of controlNames) {
      await user.click(screen.getByRole("button", { name }));
      expect(body).toHaveFocus();
    }
    expect(handlers.onSendKeys.mock.calls).toEqual([
      [["enter"]],
      [["up"]],
      [["space"]],
      [["left"]],
      [["down"]],
      [["right"]],
    ]);

    rerender(<StatefulInteractionRegion {...handlers} actionsDisabled />);
    handlers.onSendKeys.mockClear();
    handlers.onExpandPreview.mockClear();
    for (const name of controlNames) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("aria-disabled", "true");
      await user.click(button);
    }
    expect(handlers.onSendKeys).not.toHaveBeenCalled();
    expect(handlers.onExpandPreview).not.toHaveBeenCalled();
  });
});

it("focuses the terminal for standalone slash commands except exit and quit", async () => {
  updatePreferences({ enterToSend: true });
  const cases = [
    ["/plan", true],
    ["/model", true, true],
    ["/exit", false],
    ["/quit", false],
    ["/model custom", false],
    [" /plan", false],
  ] as const;
  for (const [message, expands, alreadyOpen] of cases) {
    try {
      const user = userEvent.setup();
      const handlers = props();
      render(<StatefulInteractionRegion {...handlers} />);
      const textarea = screen.getByRole("textbox");
      const toggle = screen.getByRole("button", { name: "Terminal" });
      if (alreadyOpen) await user.click(toggle);
      textarea.focus();
      fireEvent.change(textarea, { target: { value: message } });
      await act(async () => fireEvent.keyDown(textarea, { key: "Enter" }));
      expect(handlers.onSendMessage).toHaveBeenCalledWith(message);
      expect(toggle).toHaveAttribute("aria-expanded", String(expands));
      expect(handlers.onExpandPreview).toHaveBeenCalledTimes(expands && !alreadyOpen ? 1 : 0);
      if (expands) {
        const body = getPreviewBody(toggle);
        expect(body).toHaveFocus();
        expect(fireEvent.keyDown(body, { key: "Enter", repeat: true })).toBe(false);
        expect(handlers.onSendKeys).not.toHaveBeenCalled();
        fireEvent.keyUp(body, { key: "Enter" });
        await user.keyboard("{Enter}{ArrowDown}");
        fireEvent.keyDown(body, { key: "ArrowDown", repeat: true });
        expect(handlers.onSendKeys.mock.calls).toEqual([[["enter"]], [["down"]], [["down"]]]);
        await user.click(toggle);
        await user.click(toggle);
        expect(toggle).toHaveFocus();
      } else expect(textarea).toHaveFocus();
    } finally {
      cleanup();
      sessionStorage.clear();
    }
  }
});

it("opens the terminal without taking focus back if the user moved on during delivery", async () => {
  const handlers = props();
  render(<StatefulInteractionRegion {...handlers} />);
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox"), "/help");
  const toggle = screen.getByRole("button", { name: "Terminal" });
  handlers.onSendMessage.mockImplementationOnce(async () => toggle.focus());
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveFocus();
});

it("keeps an expanded preview open and preserves edits made during delivery", async () => {
  let resolve!: () => void;
  const handlers = props();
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

it("collapses the preview with its close button even while busy and restores toggle focus", () => {
  const handlers = props();
  render(<InteractionRegion {...handlers} previewExpanded actionsDisabled />);
  const body = getPreviewBody();
  body.focus();
  fireEvent.click(screen.getByRole("button", { name: "Collapse terminal" }));
  expect(handlers.onTogglePreview).toHaveBeenCalledExactlyOnceWith();
  expect(handlers.onSendKeys).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Terminal" })).toHaveFocus();
});

it("ignores composer Escape while preserving preview, focus and draft", async () => {
  const handlers = props();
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
  const handlers = props();
  const view = render(<InteractionRegion {...handlers} previewExpanded />);
  const body = getPreviewBody();
  expect(fireEvent.keyDown(body, { key: "Escape" })).toBe(false);
  expect(handlers.onSendKeys).toHaveBeenCalledExactlyOnceWith(["interrupt"]);
  view.rerender(<InteractionRegion {...handlers} previewExpanded actionsDisabled />);
  expect(fireEvent.keyDown(body, { key: "Escape" })).toBe(false);
  expect(handlers.onSendKeys).toHaveBeenCalledTimes(1);
  expect(handlers.onTogglePreview).not.toHaveBeenCalled();
});

it("preserves editing and unrelated keyboard actions and blocks sends while busy or folded", () => {
  const handlers = props();
  const view = render(<InteractionRegion {...handlers} previewExpanded />);
  const body = getPreviewBody();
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
    const handlers = props();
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
    for (const name of ["Interrupt", "Enter", "Up", "Space", "Left", "Down", "Right"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("aria-disabled", "false");
      fireEvent.click(button);
    }
    const previewBody = getPreviewBody();
    for (const key of ["Enter", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"])
      fireEvent.keyDown(previewBody, { key });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    expect(handlers.onSendKeys).toHaveBeenCalledTimes(13);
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
    render(<StatefulInteractionRegion {...props()} />);
    const input = screen.getByRole("textbox");
    fireEvent.drop(input, {
      dataTransfer: { files: [1, 2, 3].map((n) => new File(["x"], `${n}.txt`)), items: [] },
    });
    await screen.findByText("Disk full");
    expect(input).toHaveValue("");
    expect(screen.getByText("one.txt")).toBeInTheDocument();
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
    const view = render(<StatefulInteractionRegion {...props()} />);
    fireEvent.paste(screen.getByRole("textbox"), {
      clipboardData: { files: [new File(["x"], "a.txt")] },
    });
    const signal = upload.mock.calls[0]![1];
    view.unmount();
    expect(signal.aborted).toBe(true);
    render(<StatefulInteractionRegion {...props()} />);
    await act(async () => finish(uploadResult("/tmp/old.txt")));
    expect(screen.getByRole("textbox")).toHaveValue("");
    upload.mockRestore();
  });

  it("leaves ordinary text paste alone and rejects oversized files and folders before uploading", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload");
    try {
      render(<StatefulInteractionRegion {...props()} />);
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
  render(<StatefulInteractionRegion {...props()} />);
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
    render(<StatefulInteractionRegion {...props()} />);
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
    const handlers = props();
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
    expect(screen.getByText("photo space-1.jpg")).toBeInTheDocument();
    expect(screen.getByText("photo space-2.jpg")).toBeInTheDocument();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[0]![0].name).toBe("photo.jpg");
    expect(gallery.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Attach files" }));
    await user.click(screen.getByRole("menuitem", { name: "Take photo" }));
    await user.upload(camera, file);
    await vi.waitFor(() => expect(composer).toBeEnabled());
    expect(upload).toHaveBeenCalledTimes(3);
    const removeButtons = screen.getAllByRole("button", { name: /^Remove photo space-/ });
    expect(removeButtons).toHaveLength(3);
    await user.click(removeButtons[1]!);
    expect(screen.getAllByRole("button", { name: /^Remove photo space-/ })).toEqual([
      removeButtons[0],
      removeButtons[2],
    ]);
    expect(screen.queryByText("photo space-2.jpg")).not.toBeInTheDocument();
    expect(composer).toHaveValue("before replace after");
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    upload.mockRestore();
  });

  it("rejects picker returns while busy and disables attachments", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload");
    const handlers = props();
    const view = render(<StatefulInteractionRegion {...handlers} />);
    const camera = screen.getByLabelText("Take photo");
    view.rerender(<StatefulInteractionRegion {...handlers} actionsDisabled />);
    expect(screen.getByRole("button", { name: "Attach files" })).not.toBeDisabled();
    fireEvent.change(camera, { target: { files: [new File(["x"], "a.jpg")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Session is busy");
    expect(upload).not.toHaveBeenCalled();
    upload.mockRestore();
  });

  it("shares limits, failures, upload locking and session aborts with other upload sources", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload").mockRejectedValueOnce(new Error("Storage unavailable"));
    const view = render(<StatefulInteractionRegion {...props()} key="first" />);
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
    view.rerender(<StatefulInteractionRegion {...props()} key="second" />);
    expect(signal.aborted).toBe(true);
    await act(async () => finish(uploadResult("/tmp/old.jpg")));
    expect(screen.getByRole("textbox")).toHaveValue("");
    upload.mockRestore();
  });
});

describe("session drafts", () => {
  function session(id: string, handlers = props()) {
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
        const handlers = props();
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
  const view = render(<StatefulInteractionRegion {...props()} />);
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
    const handlers = props();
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
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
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

    const limitHandlers = props();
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
  const user = userEvent.setup();
  const callbacks = props();
  render(
    <SessionDraftProvider>
      <StatefulInteractionRegion {...callbacks} />
    </SessionDraftProvider>,
  );
  const composer = screen.getByRole("textbox", { name: "Message to agent" });
  const draft = "Keep this draft /original/path";
  fireEvent.change(composer, { target: { value: draft } });
  await user.click(screen.getByRole("button", { name: "Terminal" }));
  try {
    act(() => updatePreferences({ language: "zh-CN" }));
    const getComposer = () => screen.queryByRole("textbox", { name: "发送给智能体的消息" });
    const terminal = screen.getByRole("button", { name: "终端" });
    const input = screen.getByRole("button", { name: "输入" });
    expect(getComposer()).toBe(composer);
    expect(composer).toHaveValue(draft);
    expect(terminal).toHaveAttribute("aria-expanded", "true");

    await user.click(input);
    expect(getComposer()).not.toBeInTheDocument();
    expect(terminal).toHaveAttribute("aria-expanded", "true");
    await user.click(input);
    expect(getComposer()).toHaveValue(draft);
    expect(getComposer()).toHaveFocus();
    expect(callbacks.onSendMessage).not.toHaveBeenCalled();
  } finally {
    act(() => updatePreferences({ language: "en" }));
  }
});

it("keeps idle and working status visible and independent from the terminal preview toggle", async () => {
  for (const activity of ["idle", "working"] as const) {
    try {
      const user = userEvent.setup();
      const handlers = props(activity);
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

describe("composer entry state", () => {
  function session(id: string, long = false, ready = true) {
    return (
      <SessionDraftProvider>
        <InteractionRegion
          {...props()}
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
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
    view.unmount();
    expect(sessionStorage.getItem("ahub.browser-state.v1")).not.toContain("memory only");
    render(session("persisted"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
    expect(screen.getByRole("textbox")).toHaveValue("");

    cleanup();
    sessionStorage.clear();

    const resumed = render(session("resumed", true));
    const toggle = screen.getByRole("button", { name: "Input" });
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
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
    shortView.rerender(session("other"));
    expect(screen.getByRole("textbox")).toBeVisible();
    shortView.rerender(session("short"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
    longView.rerender(session("other"));
    longView.rerender(session("long", true));
    expect(screen.getByRole("textbox")).toBeVisible();

    cleanup();
    sessionStorage.clear();

    const draftView = render(session("draft"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "unsent" } });
    fireEvent.click(screen.getByRole("button", { name: "Input" }));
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
          {...props()}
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

  it("renders a compact context window token count with full tooltip details", () => {
    const handlers = props();
    const view = render(
      <InteractionRegion
        {...handlers}
        previewExpanded={false}
        activity="idle"
        contextWindow={{ currentTokens: 28500, maxTokens: 258400 }}
      />,
    );
    const indicator = screen.getByRole("img", {
      name: "Context window: 28,500 / 258,400 tokens (11%)",
    });
    expect(indicator).toHaveTextContent("28.5k");
    expect(indicator).toHaveAttribute("title", "Context window: 28,500 / 258,400 tokens (11%)");

    view.rerender(
      <InteractionRegion
        {...handlers}
        previewExpanded={false}
        activity="working"
        contextWindow={{ currentTokens: 17258, maxTokens: null }}
      />,
    );
    const withoutLimit = screen.getByRole("img", { name: "Context window: 17,258 tokens" });
    expect(withoutLimit).toHaveTextContent("17.3k");

    view.rerender(
      <InteractionRegion
        {...handlers}
        previewExpanded={false}
        activity="idle"
        contextWindow={{ currentTokens: 999_500, maxTokens: 1_000_000 }}
      />,
    );
    expect(
      screen.getByRole("img", { name: "Context window: 999,500 / 1,000,000 tokens (100%)" }),
    ).toHaveTextContent("1M");

    view.rerender(
      <InteractionRegion
        {...handlers}
        previewExpanded={false}
        activity="idle"
        contextWindow={null}
      />,
    );
    expect(screen.queryByRole("img", { name: /Context window:/ })).not.toBeInTheDocument();
  });
});

it("limits active recording to six minutes and retains the clip for upload retries", async () => {
  const { api } = await import("../../src/client/api/client");
  let rejectUpload!: (error: Error) => void;
  const firstAttempt = new Promise<UploadAttachment>((_, reject) => {
    rejectUpload = reject;
  });
  const upload = vi
    .spyOn(api, "upload")
    .mockReturnValueOnce(firstAttempt)
    .mockResolvedValue({ ...uploadResult("/tmp/clip.weba"), type: "audio/webm" });
  const { getUserMedia, stop } = mockAudioRecorder();
  getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  const user = userEvent.setup();
  render(<StatefulInteractionRegion {...props()} />);
  await user.click(screen.getByRole("button", { name: "Attach files" }));
  await user.click(screen.getByRole("menuitem", { name: "Record audio" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Allow microphone");
  vi.useFakeTimers();
  try {
    await act(async () => {
      fireEvent.click(screen.getByText("Record again"));
    });
    act(() => vi.advanceTimersByTime(60000));
    fireEvent.click(screen.getByText("Pause"));
    act(() => vi.advanceTimersByTime(360000));
    fireEvent.click(screen.getByText("Resume"));
    act(() => vi.advanceTimersByTime(299999));
    expect(stop).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(/06:00 \/ 06:00/)).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
  expect(stop).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("audio")).toHaveAttribute("src", "blob:preview");
  await user.click(screen.getByText("Add"));
  expect(upload).toHaveBeenCalledOnce();
  expect(upload.mock.calls[0][0]).toMatchObject({
    name: expect.stringMatching(/\.weba$/),
    type: "audio/webm",
    size: 4,
  });
  expect(screen.getByText("Record again")).toBeDisabled();
  expect(screen.getByText("Cancel")).toBeDisabled();
  await act(async () => {
    rejectUpload(new Error("offline"));
  });
  expect(dialog).toHaveTextContent("Upload failed");
  expect(dialog.querySelector("audio")).toHaveAttribute("src", "blob:preview");
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload.mock.calls.map((call) => call[3])).toEqual(["recording", "recording"]);
  expect(upload.mock.calls[1][0]).toBe(upload.mock.calls[0][0]);
  expect(dialog).not.toBeInTheDocument();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  await user.click(await screen.findByRole("button", { name: "Preview clip.weba" }));
  expect(screen.getByRole("dialog").querySelector("audio")).toBeInTheDocument();
});

it("sends voice instructions directly from the toolbar without expanding the composer or re-uploading on send retry", async () => {
  const { api } = await import("../../src/client/api/client");
  const { VOICE_RECORDING_INSTRUCTION } = await import("../../src/client/upload-lines");
  const upload = vi
    .spyOn(api, "upload")
    .mockResolvedValue({ ...uploadResult("/tmp/voice.weba"), type: "audio/webm" });
  vi.stubGlobal("isSecureContext", false);
  const unsupported = render(<StatefulInteractionRegion {...props()} />);
  expect(screen.queryByRole("button", { name: "Voice instruction" })).not.toBeInTheDocument();
  unsupported.unmount();

  mockAudioRecorder();
  const handlers = props();
  const messageScroll = document.createElement("div");
  Object.defineProperty(messageScroll, "scrollHeight", { value: 640, configurable: true });
  messageScroll.scrollTop = 100;
  handlers.onSendMessage
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockResolvedValue(undefined);
  const user = userEvent.setup();
  render(
    <SessionDraftProvider>
      <StatefulInteractionRegion {...handlers} messageScroll={messageScroll} />
    </SessionDraftProvider>,
  );

  // Keep an existing draft and collapse the composer.
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "keep my draft" } });
  await user.click(screen.getByRole("button", { name: "Input" }));
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

  const voiceButton = screen.getByRole("button", { name: "Voice instruction" });
  await user.click(voiceButton);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

  const dialog = await screen.findByRole("dialog", { name: "Voice instruction" });
  // One-step Send while recording.
  await user.click(await screen.findByRole("button", { name: "Send" }));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0]?.[3]).toBe("recording");
  expect(await screen.findByRole("alert")).toHaveTextContent("Disconnected");
  expect(dialog.querySelector("audio")).toHaveAttribute("src", "blob:preview");

  // Retrying send reuses the uploaded attachment without re-uploading.
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await vi.waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Voice instruction" })).not.toBeInTheDocument(),
  );
  await vi.waitFor(() => expect(messageScroll.scrollTop).toBe(640));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(handlers.onSendMessage).toHaveBeenCalledTimes(2);
  expect(handlers.onSendMessage).toHaveBeenLastCalledWith(
    `1. /tmp/voice.weba (upload: "voice.weba", audio/webm)\n\n${VOICE_RECORDING_INSTRUCTION}`,
    { reportError: false },
  );
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(voiceButton).toHaveFocus();

  // Recording again after a send failure uploads the new clip instead of reusing the old one.
  handlers.onSendMessage.mockRejectedValueOnce(new Error("Disconnected"));
  await user.click(voiceButton);
  await user.click(await screen.findByRole("button", { name: "Send" }));
  expect(upload).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole("alert")).toHaveTextContent("Disconnected");
  await user.click(screen.getByRole("button", { name: "Record again" }));
  await user.click(await screen.findByRole("button", { name: "Send" }));
  await vi.waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Voice instruction" })).not.toBeInTheDocument(),
  );
  expect(upload).toHaveBeenCalledTimes(3);

  // Expanding composer confirms the existing text draft was untouched.
  await user.click(screen.getByRole("button", { name: "Input" }));
  expect(screen.getByRole("textbox")).toHaveValue("keep my draft");
});
