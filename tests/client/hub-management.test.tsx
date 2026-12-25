// @vitest-environment jsdom

import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { HubOperation, InteractionResponse } from "../../src/shared/api-contract";

import { api } from "../../src/client/api/client";
import { CreateSession } from "../../src/client/components/CreateSessionDialog";
import { ManageSession as ControlledManageSession } from "../../src/client/components/ManageSession";
import { SessionReader } from "../../src/client/components/SessionReader";
import { workspaceHome } from "../../src/client/node-path";
import { SessionPage } from "../../src/client/SessionPage";
import { updatePreferences } from "../../src/client/state/preferences";
import { SessionCache, SessionMessageCache } from "../../src/client/state/session-cache";
import { useHubOperation } from "../../src/client/state/use-hub-operation";
import { flushClientTimers as flush, resetClientTestState } from "./client-test-state";
import { baseSession, firstPage, SESSION_ID, UPDATE_REVISION } from "./session.fixtures";

function ManageSession({
  onChanged,
  onDeleted,
  ...props
}: Omit<ComponentProps<typeof ControlledManageSession>, "controller"> & {
  onChanged: () => void;
  onDeleted?: () => void;
}) {
  const controller = useHubOperation(props.session.id, (operation) => {
    if (operation.type === "delete") {
      if (onDeleted) onDeleted();
      else window.location.assign(workspaceHome());
    } else onChanged();
  });
  return <ControlledManageSession {...props} controller={controller} />;
}

const pending: HubOperation = {
  phase: null,
  attachCommand: null,
  operationId: "test-operation",
  type: "create",
  status: "pending",
  sessionId: null,
  error: null,
  createdAt: "2026-10-16T00:00:00Z",
  updatedAt: "2026-10-16T00:00:00Z",
};
const connectedInteraction: InteractionResponse = {
  supported: true,
  state: "connected",
  activity: null,
  supersededBySessionId: null,
  attachCommand: null,
};

it("refreshes the catalog and applies updated session detail when resume, exit, or archive succeeds", async () => {
  for (const operation of ["resume", "exit", "archive"] as const) {
    try {
      const page = firstPage;
      const cache = new SessionCache(new SessionMessageCache(), undefined);
      const interaction = { ...page.interaction, attachCommand: "tmux attach -t updated" };
      const messages = vi.spyOn(api, "messages").mockResolvedValueOnce(page);
      sessionStorage.setItem(`ahub.operation.${SESSION_ID}`, pending.operationId);
      let finishOperation!: (result: HubOperation) => void;
      vi.spyOn(api, "operation").mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOperation = resolve;
          }),
      );
      const onCatalogChanged = vi.fn();
      const view = render(
        <SessionPage sessionId={SESSION_ID} cache={cache} onCatalogChanged={onCatalogChanged} />,
      );
      const message = await screen.findByText("Hello");
      expect(messages).toHaveBeenCalledTimes(1);
      const scroll = message.closest(".message-scroll")!;
      scroll.scrollTop = 42;

      await act(async () => {
        finishOperation({
          ...pending,
          type: operation === "resume" ? "create" : operation,
          ...(operation === "resume" ? { mode: "resume" } : {}),
          status: "succeeded",
          sessionId: SESSION_ID,
        });
      });

      expect(onCatalogChanged).toHaveBeenCalledOnce();
      view.rerender(
        <SessionPage
          sessionId={SESSION_ID}
          sessionDetail={{
            session: {
              ...page.session,
              title: "Updated session",
              status: operation === "archive" ? "archived" : "normal",
            },
            interaction,
            revision: UPDATE_REVISION,
            total: page.total,
          }}
          cache={cache}
          onCatalogChanged={onCatalogChanged}
        />,
      );
      expect(messages).toHaveBeenCalledTimes(1);
      expect(cache.messages(SESSION_ID)?.items).toBe(page.items);
      expect(cache.messages(SESSION_ID)?.interaction).toBe(interaction);
      expect(screen.getByText("Updated session")).toBeInTheDocument();
      expect(screen.getByText("Hello")).toBe(message);
      expect(scroll.scrollTop).toBe(42);
    } finally {
      resetClientTestState();
      vi.restoreAllMocks();
    }
  }
});

describe("hub management", () => {
  it("uses current interaction state for ordered management actions", async () => {
    const command = "tmux attach-session -t test";
    const exit = vi.spyOn(api, "exitSession").mockResolvedValue({ ...pending, type: "exit" });
    const session = { ...baseSession, sourceId: "native", itemCount: 0 };
    const connected: InteractionResponse = {
      supported: true,
      state: "connected",
      activity: null,
      supersededBySessionId: null,
      attachCommand: command,
    };
    const { result } = renderHook(() => useHubOperation(session.id, vi.fn()));
    const controller = {
      ...result.current,
      busy: false,
      start: vi.fn(async (request: () => Promise<HubOperation>) => {
        await request();
      }),
    };
    const renderControls = (interaction: InteractionResponse | null, busy = false) => (
      <ControlledManageSession
        session={session}
        interaction={interaction}
        controller={{ ...controller, busy }}
      />
    );
    const view = render(renderControls(connected));
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    open();
    expect(
      Array.from(
        document.querySelectorAll(".session-action-menu button"),
        (button) => button.textContent,
      ),
    ).toEqual(["Archive session", "Delete session", "Handoff binding", "Exit session"]);
    view.rerender(renderControls(connected, true));
    expect(screen.getByRole("button", { name: "Exit session" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Archive session" })).toBeDisabled();
    view.rerender(renderControls({ ...connected, state: "disconnected", attachCommand: null }));
    expect(screen.queryByRole("button", { name: "Exit session" })).not.toBeInTheDocument();
    view.rerender(renderControls(connected));
    fireEvent.click(screen.getByRole("button", { name: "Exit session" }));
    await flush();
    expect(exit).toHaveBeenCalledWith(session.id);
    expect(document.querySelector(".session-action-menu")).toBeNull();
  });
  it("renders management and creates requests without randomUUID in an HTTP context", async () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const create = vi.spyOn(api, "createSession").mockResolvedValue(pending);
    const archive = vi
      .spyOn(api, "archiveSession")
      .mockResolvedValue({ ...pending, type: "archive", phase: "waiting_exit" });
    const session = { ...baseSession, sourceId: "native", itemCount: 0 };
    render(<ManageSession session={session} onChanged={vi.fn()} />);
    render(
      <CreateSession onClose={vi.fn()} project="/project" projects={[]} onCreated={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    expect(document.querySelector(".session-action-menu")?.textContent).toBe(
      "Archive sessionDelete sessionResume session",
    );
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");
    fireEvent.click(screen.getByRole("button", { name: "Create session" }));
    await flush();
    expect(archive).toHaveBeenCalledWith(session.id);
    expect(screen.getByText("Waiting for exit")).toBeInTheDocument();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionMode: "default",
        requestId: expect.stringMatching(/^[a-f0-9]{32}$/),
      }),
    );
  });

  it("uses a new request after definite failure but preserves it for uncertain retries", async () => {
    const create = vi
      .spyOn(api, "createSession")
      .mockResolvedValueOnce({ ...pending, status: "failed" })
      .mockRejectedValueOnce(new Error("network failure"))
      .mockRejectedValueOnce(new Error("network failure"))
      .mockResolvedValueOnce({ ...pending, status: "unknown" })
      .mockResolvedValueOnce(pending);
    render(
      <CreateSession onClose={vi.fn()} project="/project" projects={[]} onCreated={vi.fn()} />,
    );
    expect(screen.queryByRole("textbox", { name: "Model" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).not.toBeInTheDocument();
    try {
      for (let i = 0; i < 5; i++) {
        if (i === 3) {
          act(() => updatePreferences({ showModelOptions: true }));
          fireEvent.change(screen.getByRole("combobox", { name: "Permission mode" }), {
            target: { value: "auto" },
          });
          fireEvent.change(screen.getByRole("textbox", { name: "Model" }), {
            target: { value: "retry-model" },
          });
          fireEvent.change(screen.getByRole("combobox", { name: "Reasoning effort" }), {
            target: { value: "high" },
          });
        }
        fireEvent.click(screen.getByRole("button", { name: "Create session" }));
        await flush();
      }
      const ids = create.mock.calls.map(([input]) => input.requestId);
      expect(ids[1]).not.toBe(ids[0]);
      expect(ids[2]).toBe(ids[1]);
      expect(ids[3]).not.toBe(ids[1]);
      expect(ids[4]).not.toBe(ids[3]);
      expect(create.mock.calls[3]![0]).toMatchObject({ model: "retry-model", effort: "high" });
    } finally {
      act(() => updatePreferences({ showModelOptions: false }));
    }
  });
  it("shows a separate creation placeholder, disables duplicate submits, and navigates only after observation", async () => {
    vi.useFakeTimers();
    const create = vi.spyOn(api, "createSession").mockResolvedValue(pending);
    vi.spyOn(api, "operation").mockResolvedValue({
      ...pending,
      status: "succeeded",
      sessionId: SESSION_ID,
    });
    const onCreated = vi.fn();
    render(
      <CreateSession
        onClose={vi.fn()}
        project="/project with spaces"
        projects={[]}
        onCreated={onCreated}
      />,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable worktree" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Permission mode" }), {
      target: { value: "auto" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create session" }));
    await flush();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectDirectory: "/project with spaces",
        worktree: true,
        permissionMode: "auto",
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("pending");
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDisabled();
    expect(onCreated).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION_ID }));
  });
  it("ignores legacy creation recovery markers", async () => {
    sessionStorage.setItem("ahub.operation.create", pending.operationId);
    const get = vi.spyOn(api, "operation");
    render(
      <CreateSession onClose={vi.fn()} project="/project" projects={[]} onCreated={vi.fn()} />,
    );
    await flush();
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create session" })).toBeEnabled();
  });
  it("offers archive without a binding and refreshes after observed completion", async () => {
    vi.useFakeTimers();
    const session = { ...baseSession, sourceId: "native", itemCount: 0 };
    const onChanged = vi.fn();
    const archive = vi
      .spyOn(api, "archiveSession")
      .mockResolvedValue({ ...pending, type: "archive", sessionId: SESSION_ID });
    vi.spyOn(api, "operation").mockResolvedValue({
      ...pending,
      type: "archive",
      sessionId: SESSION_ID,
      status: "succeeded",
    });
    const view = render(<ManageSession session={session} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    expect(screen.getByRole("button", { name: "Archive session" })).toBeEnabled();
    view.rerender(<ManageSession session={session} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    expect(screen.getByRole("dialog", { name: "Archive session" })).toBeInTheDocument();
    expect(archive).not.toHaveBeenCalled();
    view.rerender(
      <ManageSession session={{ ...session, status: "archived" as const }} onChanged={onChanged} />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.rerender(<ManageSession session={session} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(archive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive session" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    await flush();
    expect(archive).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Archive session" })).not.toBeInTheDocument();
    view.rerender(
      <ManageSession session={{ ...session, status: "archived" as const }} onChanged={onChanged} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onChanged).toHaveBeenCalledOnce();
  });
  it("refreshes an already archived session when recovering a successful archive operation", async () => {
    sessionStorage.setItem(`ahub.operation.${SESSION_ID}`, pending.operationId);
    vi.spyOn(api, "operation").mockResolvedValue({
      ...pending,
      type: "archive",
      sessionId: SESSION_ID,
      status: "succeeded",
    });
    const onChanged = vi.fn();
    const session = {
      ...baseSession,
      sourceId: "native",
      status: "archived" as const,
    };
    render(<ManageSession session={session} onChanged={onChanged} />);
    await flush();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(`ahub.operation.${SESSION_ID}`)).toBeNull();
  });
  it("requires confirmation and displays deleting phases", async () => {
    const phases = [
      ["deleting", "Deleting history"],
      ["confirming_delete", "Confirming deletion"],
    ] as const;
    for (const [phase, label] of phases) {
      try {
        const session = {
          ...baseSession,
          sourceId: "native",
          status: "normal" as const,
        };
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        const deletion = vi
          .spyOn(api, "deleteSession")
          .mockResolvedValue({ ...pending, type: "delete", phase, sessionId: SESSION_ID });
        render(<ManageSession session={session} onChanged={vi.fn()} />);
        fireEvent.click(screen.getByRole("button", { name: "Session management" }));
        fireEvent.click(screen.getByRole("button", { name: "Delete session" }));
        expect(deletion).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "Delete session" })).not.toBeInTheDocument();
        expect(screen.getByRole("dialog", { name: "Delete session" })).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(deletion).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Session management" }));
        fireEvent.click(screen.getByRole("button", { name: "Delete session" }));
        fireEvent(
          screen.getByRole("dialog", { name: "Delete session" }),
          new Event("cancel", { cancelable: true }),
        );
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(deletion).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Session management" }));
        fireEvent.click(screen.getByRole("button", { name: "Delete session" }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
        await flush();
        expect(confirm).not.toHaveBeenCalled();
        expect(deletion).toHaveBeenCalledOnce();
        expect(screen.getByText(label)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Delete session" })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Session management" }));
        expect(screen.getByRole("button", { name: "Delete session" })).toBeDisabled();
      } finally {
        cleanup();
        sessionStorage.clear();
        vi.restoreAllMocks();
      }
    }
  });

  it("offers Handoff binding only when connected, tracks busy state, and reports errors", async () => {
    let finish!: () => void;
    const handoff = vi.spyOn(api, "handoffPaneBinding").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const onChanged = vi.fn();
    const onHandoffBusyChange = vi.fn();
    const session = { ...baseSession, sourceId: "native", status: "live" as const };
    const view = render(
      <ManageSession
        session={session}
        interaction={{ ...connectedInteraction, state: "disconnected" }}
        onChanged={onChanged}
        onHandoffBusyChange={onHandoffBusyChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    expect(screen.queryByRole("button", { name: "Handoff binding" })).not.toBeInTheDocument();

    view.rerender(
      <ManageSession
        session={session}
        interaction={connectedInteraction}
        onChanged={onChanged}
        onHandoffBusyChange={onHandoffBusyChange}
      />,
    );
    const handoffButton = screen.getByRole("button", { name: "Handoff binding" });
    expect(handoffButton).toHaveAttribute(
      "title",
      "Hand off this pane’s binding to the active agent session.",
    );
    fireEvent.click(handoffButton);
    expect(handoff).toHaveBeenCalledExactlyOnceWith(SESSION_ID);
    expect(onHandoffBusyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    expect(screen.getByRole("button", { name: "Handoff binding" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Exit session" })).toBeDisabled();

    await act(async () => finish());
    expect(onChanged).not.toHaveBeenCalled();
    expect(onHandoffBusyChange).toHaveBeenLastCalledWith(false);

    handoff.mockRejectedValueOnce(new Error("handoff failed"));
    fireEvent.click(screen.getByRole("button", { name: "Handoff binding" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("handoff failed");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss interaction error" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("isolates in-flight handoff state across session switches and clears busy on unmount", async () => {
    let rejectFirst!: (reason: unknown) => void;
    let finishSecond!: () => void;
    vi.spyOn(api, "handoffPaneBinding")
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishSecond = resolve;
          }),
      );
    const onChanged = vi.fn();
    const onHandoffBusyChange = vi.fn();
    const firstSession = {
      ...baseSession,
      id: SESSION_ID,
      sourceId: "native",
      status: "live" as const,
    };
    const secondSession = {
      ...baseSession,
      id: "019d8000-0000-7000-8000-000000000099",
      sourceId: "native-2",
      status: "live" as const,
    };
    const view = render(
      <ManageSession
        session={firstSession}
        interaction={connectedInteraction}
        onChanged={onChanged}
        onHandoffBusyChange={onHandoffBusyChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    fireEvent.click(screen.getByRole("button", { name: "Handoff binding" }));
    expect(onHandoffBusyChange).toHaveBeenLastCalledWith(true);

    view.rerender(
      <ManageSession
        session={secondSession}
        interaction={connectedInteraction}
        onChanged={onChanged}
        onHandoffBusyChange={onHandoffBusyChange}
      />,
    );
    expect(onHandoffBusyChange).toHaveBeenLastCalledWith(false);
    await act(async () => rejectFirst(new Error("stale handoff failed")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Session management" }));
    expect(screen.getByRole("button", { name: "Handoff binding" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Handoff binding" }));
    expect(onHandoffBusyChange).toHaveBeenLastCalledWith(true);

    view.unmount();
    expect(onHandoffBusyChange).toHaveBeenLastCalledWith(false);
    await act(async () => finishSecond());
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("renders status details inline and flips the action menu away from the right viewport edge", async () => {
    vi.spyOn(api, "handoffPaneBinding").mockRejectedValueOnce(new Error("inline handoff failed"));
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 400 });
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("session-menu-host")) return new DOMRect(350, 16, 32, 32);
        if (this.classList.contains("session-action-menu")) return new DOMRect(350, 54, 160, 166);
        return new DOMRect();
      });
    try {
      const session = { ...baseSession, sourceId: "native", status: "live" as const };
      const { container } = render(
        <ManageSession session={session} interaction={connectedInteraction} onChanged={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Session management" }));
      const popup = container.querySelector<HTMLElement>(".session-action-menu")!;
      expect(popup.style.left).toBe("auto");
      expect(popup.style.right).toBe("0px");

      fireEvent.click(screen.getByRole("button", { name: "Handoff binding" }));
      await flush();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("inline handoff failed");
      expect(container.querySelector(".session-management")).toContainElement(alert);
    } finally {
      rectSpy.mockRestore();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });
});

it("offers auto and yolo resume dialogs from the session menu and shares operation occupancy", async () => {
  for (const mode of ["auto", "yolo"] as const) {
    try {
      const create = vi
        .spyOn(api, "createSession")
        .mockRejectedValueOnce(new Error("network failure"))
        .mockRejectedValueOnce(new Error("network failure"))
        .mockResolvedValue({ ...pending, mode: "resume", sessionId: SESSION_ID });
      const session = { ...baseSession, resume: { allowed: true, reason: null } };
      const openResume = () => {
        fireEvent.click(screen.getByRole("button", { name: "Session management" }));
        fireEvent.click(screen.getByRole("button", { name: "Resume session" }));
      };
      const setLaunchOptions = (permissionMode: string, model: string, effort: string) => {
        fireEvent.change(screen.getByRole("combobox", { name: "Permission mode" }), {
          target: { value: permissionMode },
        });
        fireEvent.change(screen.getByRole("textbox", { name: "Model" }), {
          target: { value: model },
        });
        fireEvent.change(screen.getByRole("combobox", { name: "Reasoning effort" }), {
          target: { value: effort },
        });
      };
      render(<ManageSession session={session} onChanged={vi.fn()} />);
      openResume();
      expect(screen.getByRole("dialog", { name: "Resume session" })).toBeVisible();
      expect(screen.getByRole("heading", { name: "Resume session" })).toHaveFocus();
      expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");
      expect(screen.queryByRole("textbox", { name: "Model" })).not.toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).not.toBeInTheDocument();
      act(() => updatePreferences({ showModelOptions: true }));
      expect(screen.queryByRole("checkbox", { name: "Enable worktree" })).not.toBeInTheDocument();
      setLaunchOptions(mode, "discarded-model", "xhigh");
      act(() => updatePreferences({ permissionMode: mode }));
      act(() => updatePreferences({ permissionMode: "default" }));
      expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue(mode);
      fireEvent.click(screen.getByRole("button", { name: "Close resume session" }));
      openResume();
      expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");
      expect(screen.getByRole("textbox", { name: "Model" })).toHaveValue("");
      expect(screen.getByRole("combobox", { name: "Reasoning effort" })).toHaveValue("");
      setLaunchOptions(mode, " custom-model ", "high");
      fireEvent.click(screen.getByRole("button", { name: "Resume session" }));
      await flush();
      expect(create).toHaveBeenCalledWith({
        resumeSessionId: session.id,
        permissionMode: mode,
        model: "custom-model",
        effort: "high",
        requestId: expect.any(String),
      });
      const requestId = create.mock.calls[0]![0].requestId;
      openResume();
      expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");
      expect(screen.getByRole("textbox", { name: "Model" })).toHaveValue("");
      expect(screen.getByRole("combobox", { name: "Reasoning effort" })).toHaveValue("");
      setLaunchOptions(mode, "custom-model", "high");
      fireEvent.click(screen.getByRole("button", { name: "Resume session" }));
      await flush();
      expect(create).toHaveBeenLastCalledWith({
        resumeSessionId: session.id,
        permissionMode: mode,
        model: "custom-model",
        effort: "high",
        requestId,
      });
      openResume();
      fireEvent.click(screen.getByRole("button", { name: "Resume session" }));
      await flush();
      expect(create).toHaveBeenLastCalledWith({
        resumeSessionId: session.id,
        permissionMode: "default",
        requestId: expect.any(String),
      });
      expect(create.mock.calls[2]![0].requestId).not.toBe(requestId);
      fireEvent.click(screen.getByRole("button", { name: "Session management" }));
      expect(screen.getByRole("button", { name: "Archive session" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Resume session" })).toBeDisabled();
      expect(screen.getByText("resume · pending")).toBeInTheDocument();
    } finally {
      cleanup();
      updatePreferences({ showModelOptions: false });
      sessionStorage.clear();
      vi.restoreAllMocks();
    }
  }
});

it("disables Resume with reason when unavailable, hides it for live or archived sessions", () => {
  const unavailable = {
    ...baseSession,
    resume: { allowed: false, reason: "Working directory unavailable" },
  };
  const view = render(<ManageSession session={unavailable} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Session management" }));
  const resumeButton = screen.getByRole("button", { name: "Resume session" });
  expect(resumeButton).toBeDisabled();
  expect(resumeButton).toHaveAttribute("title", "Working directory unavailable");
  view.rerender(
    <ManageSession
      session={{ ...baseSession, status: "live" }}
      interaction={connectedInteraction}
      onChanged={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "Resume session" })).not.toBeInTheDocument();
  view.rerender(
    <ManageSession session={{ ...baseSession, status: "archived" }} onChanged={vi.fn()} />,
  );
  expect(screen.queryByRole("button", { name: "Resume session" })).not.toBeInTheDocument();
});

it("omits interaction controls when the terminal is not connected", () => {
  for (const state of ["disconnected", "unbound", "superseded"] as const) {
    const reader = render(
      <SessionReader
        context={{
          ...firstPage,
          interaction: {
            ...connectedInteraction,
            state,
            supersededBySessionId: state === "superseded" ? "replacement" : null,
          },
        }}
        readerLoading={false}
        readerBusy={false}
        onLoadMore={vi.fn()}
      />,
    );
    expect(screen.queryByRole("region", { name: "Session interaction" })).not.toBeInTheDocument();
    expect(reader.container.querySelector(".interaction-dock")?.childElementCount).toBe(0);
    reader.unmount();
  }
});

it("initializes creation options only when opening the dialog", () => {
  const agents = [
    { nickname: "default", runtimeName: "Codex" },
    { nickname: "work", runtimeName: "Codex" },
    { nickname: "other", runtimeName: "Codex" },
  ];
  act(() => updatePreferences({ defaultAgent: "default", permissionMode: "default" }));
  const props = { agents, project: "/project", projects: [], onCreated: vi.fn() };
  const view = render(<CreateSession onClose={vi.fn()} {...props} />);
  expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");
  expect(screen.getByLabelText("Session agent")).toHaveValue("default");
  fireEvent.change(screen.getByLabelText("Session agent"), { target: { value: "work" } });
  fireEvent.change(screen.getByLabelText("Project directory"), { target: { value: "/manual" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Enable worktree" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Permission mode" }), {
    target: { value: "auto" },
  });
  act(() => updatePreferences({ defaultAgent: "other", worktree: true, permissionMode: "auto" }));
  act(() => updatePreferences({ worktree: false, permissionMode: "default" }));
  view.rerender(<CreateSession onClose={vi.fn()} {...props} project="/updated" />);
  expect(screen.getByLabelText("Project directory")).toHaveValue("/manual");
  expect(screen.getByRole("checkbox", { name: "Enable worktree" })).toBeChecked();
  expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("auto");
  expect(screen.getByLabelText("Session agent")).toHaveValue("work");
  view.unmount();
  render(<CreateSession onClose={vi.fn()} {...props} />);
  expect(screen.getByLabelText("Session agent")).toHaveValue("other");
  expect(screen.getByLabelText("Project directory")).toHaveValue("/project");
  expect(screen.getByRole("checkbox", { name: "Enable worktree" })).not.toBeChecked();
  expect(screen.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");
});

it("hides archive when management.archive is false while keeping delete and exit", async () => {
  const session = {
    ...baseSession,
    origin: { ...baseSession.origin, agent: "glm", runtimeName: "Claude Code" },
  };
  render(
    <ManageSession
      session={session}
      management={{ archive: false }}
      interaction={{
        supported: true,
        state: "connected",
        activity: null,
        supersededBySessionId: null,
        attachCommand: "tmux attach-session -t claude-test",
      }}
      onChanged={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Session management" }));
  expect(screen.queryByRole("button", { name: "Archive session" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Delete session" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Exit session" })).toBeInTheDocument();
});
