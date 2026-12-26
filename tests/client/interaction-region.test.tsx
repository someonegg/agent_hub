// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";
import { setSessionComposerExpanded } from "../../src/client/state/composer-preferences";
import { updatePreferences } from "../../src/client/state/preferences";
import { SessionDraftProvider } from "../../src/client/state/session-drafts";
import { getPreviewBody, props, StatefulInteractionRegion } from "./interaction-region.fixtures";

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
      "interaction-actions",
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
    expect(screen.getByRole("button", { name: "Attach files" })).toHaveFocus();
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
      const status = screen.getByRole("status", { name: activity === "idle" ? "Idle" : "Working" });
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
