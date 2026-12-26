// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { InteractionComposer as Composer } from "../../src/client/components/InteractionComposer";
import { updatePreferences } from "../../src/client/state/preferences";
import { useSessionDraft } from "../../src/client/state/session-drafts";
import { useAttachmentUpload } from "../../src/client/state/use-attachment-upload";

function InteractionComposer(
  props: Omit<React.ComponentProps<typeof Composer>, "draft" | "upload">,
) {
  const draft = useSessionDraft("composer-test");
  const upload = useAttachmentUpload(
    "composer-test",
    props.actionsDisabled || !!props.interactionSending,
    draft.addAttachment,
  );
  return <Composer {...props} draft={draft} upload={upload} />;
}

function props() {
  return {
    actionsDisabled: false,
    composerExpanded: true,
    composerFocusRequest: 0,
    error: null,
    onDismissError: vi.fn(),
    onSendMessage: vi.fn().mockResolvedValue(undefined),
    onCommandSent: vi.fn(),
    scrollToEnd: vi.fn(),
  };
}

it("keeps a draft and its error when collapsed", () => {
  const handlers = { ...props(), error: "send failed" };
  const view = render(<InteractionComposer {...handlers} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft" } });
  view.rerender(<InteractionComposer {...handlers} composerExpanded={false} />);
  expect(screen.getByRole("alert")).toHaveTextContent("send failed");
  view.rerender(<InteractionComposer {...handlers} />);
  expect(screen.getByRole("textbox")).toHaveValue("draft");
});

it("inserts a newline on Enter, sends on Shift+Enter, and clears after success", async () => {
  const handlers = props();
  const user = userEvent.setup();
  render(<InteractionComposer {...handlers} />);
  const textarea = screen.getByRole("textbox", { name: "Message to agent" });
  expect(textarea).toHaveAttribute("rows", "3");
  await user.type(textarea, "line one{enter}line two");
  expect(textarea).toHaveValue("line one\nline two");
  expect(handlers.onSendMessage).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
  });
  expect(handlers.onSendMessage).toHaveBeenCalledWith("line one\nline two");
  expect(textarea).toHaveValue("");
});

it("keeps Send focusable but blocks activation for blank input", async () => {
  const handlers = props();
  const user = userEvent.setup();
  render(<InteractionComposer {...handlers} />);
  const textarea = screen.getByRole("textbox", { name: "Message to agent" });
  const send = screen.getByRole("button", { name: "Send" });
  expect(send).toBeEnabled();
  expect(send).toHaveAttribute("aria-disabled", "true");
  textarea.focus();
  await user.tab();
  expect(send).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.click(send);
  expect(handlers.onSendMessage).not.toHaveBeenCalled();

  await user.type(textarea, "   ");
  expect(send).toHaveAttribute("aria-disabled", "true");
  await user.click(send);
  fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
  expect(handlers.onSendMessage).not.toHaveBeenCalled();
  expect(textarea).toHaveValue("   ");
});

it("protects IME confirmation and key repeat across send-key preferences", () => {
  for (const enterToSend of [false, true]) {
    updatePreferences({ enterToSend });
    const handlers = props();
    const { unmount } = render(<InteractionComposer {...handlers} />);
    try {
      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, { target: { value: "中文" } });
      for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
        fireEvent.keyDown(textarea, { key: "Enter", shiftKey: !enterToSend, ...options });
      }
      expect(handlers.onSendMessage, String(enterToSend)).not.toHaveBeenCalled();
      expect(textarea, String(enterToSend)).toHaveValue("中文");
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: !enterToSend });
      expect(handlers.onSendMessage, String(enterToSend)).toHaveBeenCalledExactlyOnceWith("中文");
    } finally {
      unmount();
    }
  }
});

it("retains the draft after failed message delivery", async () => {
  const handlers = props();
  handlers.onSendMessage.mockRejectedValueOnce(new Error("offline"));
  render(<InteractionComposer {...handlers} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
  expect(screen.getByRole("textbox")).toHaveValue("hello");
  expect(handlers.onSendMessage).toHaveBeenCalledExactlyOnceWith("hello");
  expect(handlers.onCommandSent).not.toHaveBeenCalled();
});

it("switches send shortcuts live", async () => {
  const handlers = props();
  render(<InteractionComposer {...handlers} />);
  act(() => updatePreferences({ enterToSend: true }));
  const textarea = screen.getByRole("textbox");
  expect(textarea).toHaveAttribute(
    "placeholder",
    expect.stringContaining("Shift+Enter for newline"),
  );
  for (const message of ["hello", "/help"]) {
    fireEvent.change(textarea, { target: { value: message } });
    expect(fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true })).toBe(true);
    expect(handlers.onSendMessage).not.toHaveBeenCalled();
    await act(async () => {
      expect(fireEvent.keyDown(textarea, { key: "Enter" })).toBe(false);
    });
    expect(handlers.onSendMessage).toHaveBeenCalledWith(message);
    expect(textarea).toHaveValue("");
    handlers.onSendMessage.mockClear();
  }
});
