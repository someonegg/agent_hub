// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UploadAttachment } from "../../src/shared/uploads";

import { recordingFormat } from "../../src/client/components/AudioRecorder";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";
import {
  getPreviewBody,
  openComposer,
  props,
  StatefulInteractionRegion,
  uploadResult,
} from "./interaction-region.fixtures";
import { mockAudioRecorder } from "./mock-audio-recorder";

beforeEach(() => {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:preview"),
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
});

it("prefers Ogg Opus, then WebM Opus, then MP4 for recording", () => {
  mockAudioRecorder();
  const supported = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4"];
  vi.spyOn(MediaRecorder, "isTypeSupported").mockImplementation((mime) => supported.includes(mime));
  while (supported.length) {
    expect(recordingFormat()?.mime).toBe(supported[0]);
    supported.shift();
  }
  expect(recordingFormat()).toBeUndefined();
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
    const input = openComposer();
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
    const input = openComposer();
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
    fireEvent.paste(openComposer(), {
      clipboardData: { files: [new File(["x"], "a.txt")] },
    });
    const signal = upload.mock.calls[0]![1];
    view.unmount();
    expect(signal.aborted).toBe(true);
    render(<StatefulInteractionRegion {...props()} />);
    await act(async () => finish(uploadResult("/tmp/old.txt")));
    expect(openComposer()).toHaveValue("");
    upload.mockRestore();
  });

  it("leaves ordinary text paste alone and rejects oversized files and folders before uploading", async () => {
    const { api } = await import("../../src/client/api/client");
    const upload = vi.spyOn(api, "upload");
    try {
      render(<StatefulInteractionRegion {...props()} />);
      const input = openComposer();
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
  const input = openComposer();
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
    expect(trigger).toHaveAttribute("title", "Attach files");
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      top: 400,
      bottom: 444,
      left: 72,
      right: 116,
      width: 44,
      height: 44,
      x: 72,
      y: 400,
      toJSON: () => ({}),
    });
    await user.click(trigger);
    const menu = screen.getByRole("menu");
    expect(menu.style.left).toBe("72px");
    expect(menu.style.right).toBe("");
    expect(screen.queryByRole("menuitem", { name: "Upload history" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Choose files" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Take photo" })).toHaveFocus();
    await user.keyboard("{Home}{ArrowDown}{End}{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.change(openComposer(), { target: { value: "Draft" } });
    await user.click(trigger);
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveFocus();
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
    const composer = openComposer();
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
    const trigger = screen.getByRole("button", { name: "Attach files" });
    expect(trigger).not.toBeDisabled();
    expect(trigger).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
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
    const trigger = screen.getByRole("button", { name: "Attach files" });
    expect(trigger).not.toBeDisabled();
    expect(trigger).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const signal = upload.mock.calls[1]![1];
    view.rerender(<StatefulInteractionRegion {...props()} key="second" />);
    expect(signal.aborted).toBe(true);
    await act(async () => finish(uploadResult("/tmp/old.jpg")));
    expect(openComposer()).toHaveValue("");
    upload.mockRestore();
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
  openComposer();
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
    fireEvent.change(openComposer(), {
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

it("limits active recording to six minutes and retains the clip for upload retries", async () => {
  const { api } = await import("../../src/client/api/client");
  let rejectUpload!: (error: Error) => void;
  const firstAttempt = new Promise<UploadAttachment>((_, reject) => {
    rejectUpload = reject;
  });
  const upload = vi
    .spyOn(api, "upload")
    .mockReturnValueOnce(firstAttempt)
    .mockResolvedValue({ ...uploadResult("/tmp/clip.ogg"), type: "audio/ogg" });
  const { getUserMedia, stop } = mockAudioRecorder();
  getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  const user = userEvent.setup();
  render(<StatefulInteractionRegion {...props()} />);
  await user.click(screen.getByRole("button", { name: "Attach files" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Record audio",
    "Choose files",
    "Choose images",
    "Take photo",
  ]);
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
  await user.click(await screen.findByRole("button", { name: "Preview clip.ogg" }));
  expect(screen.getByRole("dialog").querySelector("audio")).toBeInTheDocument();
});

it("sends voice instructions directly from the toolbar without expanding the composer or re-uploading on send retry", async () => {
  const { api } = await import("../../src/client/api/client");
  const upload = vi
    .spyOn(api, "upload")
    .mockResolvedValue({ ...uploadResult("/tmp/voice.ogg"), type: "audio/ogg" });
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

  fireEvent.change(openComposer(), { target: { value: "keep my draft" } });
  await user.click(screen.getByRole("button", { name: "Input" }));
  const trigger = screen.getByRole("button", { name: "Attach files" });
  const voiceButton = screen.getByRole("button", { name: "Voice instruction" });
  await user.click(trigger);
  await user.keyboard("{Tab}");
  expect(screen.getByRole("button", { name: "Terminal" })).toHaveFocus();
  await user.click(trigger);
  await user.click(screen.getByRole("menuitem", { name: "Choose files" }));
  upload.mockResolvedValueOnce(uploadResult("/tmp/report.txt"));
  fireEvent.change(screen.getByLabelText("Choose files"), {
    target: { files: [new File(["report"], "report.txt")] },
  });
  expect(trigger).toHaveAttribute("aria-disabled", "true");
  expect(voiceButton).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("Uploading 1/1…").closest(".interaction-region")).toBeNull();
  await screen.findByText("report.txt");
  upload.mockClear();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

  await user.click(voiceButton);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

  const dialog = await screen.findByRole("dialog", { name: "Voice instruction" });
  // One-step Send while recording.
  await user.click(await screen.findByRole("button", { name: "Send" }));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0]?.[3]).toBe("recording");
  expect(await screen.findByRole("alert")).toHaveTextContent("Disconnected");
  expect(dialog.querySelector("audio")).toHaveAttribute("src", "blob:preview");

  expect(screen.getByText("report.txt")).toBeVisible();
  const expected = [
    '1. /tmp/report.txt (upload: "report.txt", text/plain)',
    "",
    "Use your built-in audio capability to read the voice instruction at `/tmp/voice.ogg` and follow the user's instructions. If you cannot read audio directly, transcribe it if possible or let the user know.",
  ].join("\n");
  expect(handlers.onSendMessage).toHaveBeenCalledWith(expected, { reportError: false });
  // Retrying send reuses the uploaded attachment without re-uploading.
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await vi.waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Voice instruction" })).not.toBeInTheDocument(),
  );
  await vi.waitFor(() => expect(messageScroll.scrollTop).toBe(640));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(handlers.onSendMessage).toHaveBeenCalledTimes(2);
  expect(handlers.onSendMessage).toHaveBeenLastCalledWith(expected, { reportError: false });
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(voiceButton).toHaveFocus();
  expect(screen.queryByText("report.txt")).not.toBeInTheDocument();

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
