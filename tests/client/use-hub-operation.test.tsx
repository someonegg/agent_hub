// @vitest-environment jsdom

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { HubOperation } from "../../src/shared/api-contract";

import { api, ApiClientError } from "../../src/client/api/client";
import { CreateSession } from "../../src/client/components/CreateSessionDialog";
import { browserStorage } from "../../src/client/state/browser-storage";
import { setSessionComposerExpanded } from "../../src/client/state/composer-preferences";
import { useHubOperation } from "../../src/client/state/use-hub-operation";
import { flushClientTimers as flush, resetClientTestState } from "./client-test-state";
import { SESSION_ID } from "./session.fixtures";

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

it("sets composer expansion according to operation mode and status", async () => {
  const cases = [
    ["resume", "succeeded", "true"],
    ["resume", "pending", "false"],
    ["resume", "failed", "false"],
    ["new", "succeeded", "false"],
  ] as const;
  for (const [mode, status, expected] of cases) {
    try {
      setSessionComposerExpanded(SESSION_ID, false);
      const onSuccess = vi.fn(() => {
        expect(browserStorage.getItem(`ahub.composer-expanded.${SESSION_ID}`)).toBe(expected);
      });
      const { result } = renderHook(() => useHubOperation(SESSION_ID, onSuccess));
      await act(async () => {
        await result.current.start(async () => ({
          ...pending,
          mode,
          status,
          sessionId: SESSION_ID,
        }));
      });
      expect(browserStorage.getItem(`ahub.composer-expanded.${SESSION_ID}`)).toBe(expected);
      expect(onSuccess).toHaveBeenCalledTimes(status === "succeeded" ? 1 : 0);
    } finally {
      resetClientTestState();
    }
  }
});

it("expands the resumed target after recovering an operation from sessionStorage", async () => {
  setSessionComposerExpanded(SESSION_ID, false);
  sessionStorage.setItem("ahub.operation.create", pending.operationId);
  vi.spyOn(api, "operation").mockResolvedValue({
    ...pending,
    mode: "resume",
    status: "succeeded",
    sessionId: SESSION_ID,
  });
  const onSuccess = vi.fn();
  renderHook(() => useHubOperation("create", onSuccess));
  await flush();
  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(browserStorage.getItem(`ahub.composer-expanded.${SESSION_ID}`)).toBe("true");
});

it("hides attach until the server supplies it and stops polling after a terminal response", async () => {
  vi.useFakeTimers();
  vi.spyOn(api, "createSession").mockResolvedValue(pending);
  const get = vi
    .spyOn(api, "operation")
    .mockResolvedValueOnce({ ...pending, attachCommand: "tmux attach-session -t test" })
    .mockResolvedValueOnce({
      ...pending,
      status: "unknown",
      attachCommand: "tmux attach-session -t test",
    });
  render(<CreateSession onClose={vi.fn()} project="/project" projects={[]} onCreated={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Create session" }));
  await flush();
  expect(screen.getByText("Starting agent")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Copy command" })).not.toBeInTheDocument();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(
    screen.getByText("No agent session detected yet. Attach to tmux to check startup progress."),
  ).toBeInTheDocument();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(sessionStorage.getItem("ahub.operation.create")).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Create session" })).toBeEnabled();
});

it("serializes manual queries and ignores a response after scope changes", async () => {
  sessionStorage.setItem("ahub.operation.stale", pending.operationId);
  let resolve!: (op: HubOperation) => void;
  const get = vi.spyOn(api, "operation").mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const success = vi.fn();
  const { result, rerender } = renderHook(({ scope }) => useHubOperation(scope, success), {
    initialProps: { scope: "stale" },
  });
  act(() => {
    result.current.check();
    result.current.check();
  });
  expect(get).toHaveBeenCalledOnce();
  const signal = get.mock.calls[0]![1]!;
  rerender({ scope: "fresh" });
  expect(signal.aborted).toBe(true);
  await act(async () => {
    resolve({ ...pending, status: "succeeded" });
  });
  expect(result.current.operation).toBeNull();
  expect(result.current.busy).toBe(false);
  expect(success).not.toHaveBeenCalled();
});

it("blocks submission during recovery and transient failures until a terminal result", async () => {
  sessionStorage.setItem("ahub.operation.recovery", pending.operationId);
  let resolve!: (op: HubOperation) => void;
  const get = vi
    .spyOn(api, "operation")
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockRejectedValueOnce(new Error("network failure"))
    .mockResolvedValueOnce({ ...pending, status: "succeeded" });
  const submit = vi.fn().mockResolvedValue(pending);
  const { result } = renderHook(() => useHubOperation("recovery", vi.fn()));
  expect(result.current.busy).toBe(true);
  await act(async () => {
    await result.current.start(submit);
  });
  expect(submit).not.toHaveBeenCalled();
  await act(async () => {
    resolve(pending);
  });
  act(() => result.current.check());
  await flush();
  expect(result.current.busy).toBe(true);
  await act(async () => {
    await result.current.start(submit);
  });
  expect(submit).not.toHaveBeenCalled();
  act(() => result.current.check());
  await flush();
  expect(get).toHaveBeenCalledTimes(3);
  expect(result.current.busy).toBe(false);
});

it("keeps failed initial recovery locked until a 404 confirms removal", async () => {
  sessionStorage.setItem("ahub.operation.recovery", pending.operationId);
  vi.spyOn(api, "operation")
    .mockRejectedValueOnce(new Error("network failure"))
    .mockRejectedValueOnce(new ApiClientError(404, "management_error", "gone"));
  const submit = vi.fn().mockResolvedValue(pending);
  const { result } = renderHook(() => useHubOperation("recovery", vi.fn()));
  await flush();
  expect(result.current.busy).toBe(true);
  await act(async () => {
    await result.current.start(submit);
  });
  expect(submit).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("ahub.operation.recovery")).toBe(pending.operationId);
  act(() => result.current.check());
  await flush();
  expect(result.current.busy).toBe(false);
  await act(async () => {
    await result.current.start(submit);
  });
  expect(submit).toHaveBeenCalledOnce();
});

it("aborts the creation query on unmount and ignores its late result", async () => {
  vi.useFakeTimers();
  vi.spyOn(api, "createSession").mockResolvedValue(pending);
  let resolve!: (operation: HubOperation) => void;
  const get = vi.spyOn(api, "operation").mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const onCreated = vi.fn();
  const view = render(
    <CreateSession onClose={vi.fn()} project="/project" projects={[]} onCreated={onCreated} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create session" }));
  await flush();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  const signal = get.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  view.unmount();
  expect(signal?.aborted).toBe(true);
  resolve({ ...pending, status: "succeeded", sessionId: SESSION_ID });
  await flush();
  expect(onCreated).not.toHaveBeenCalled();
});

it("keeps nonretryable query failures locked with a manual query and does not retry submissions", async () => {
  vi.useFakeTimers();
  sessionStorage.setItem("ahub.operation.locked", pending.operationId);
  const get = vi
    .spyOn(api, "operation")
    .mockRejectedValueOnce(new ApiClientError(403, "forbidden", "Forbidden"))
    .mockResolvedValueOnce({ ...pending, status: "failed" });
  const { result } = renderHook(() => useHubOperation("locked", vi.fn()));
  await flush();
  expect(result.current.lifecycle).toBe("stopped");
  expect(result.current.busy).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(get).toHaveBeenCalledOnce();
  act(() => result.current.check());
  await flush();
  expect(result.current.busy).toBe(false);
  const submit = vi.fn().mockRejectedValue(new Error("uncertain submission"));
  await act(async () => {
    await result.current.start(submit);
  });
  expect(result.current.errorPhase).toBe("submit");
  expect(result.current.canCheck).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(submit).toHaveBeenCalledOnce();
});

it("cancels hidden recovery reads and ignores late responses while a resumed manual read runs", async () => {
  vi.useFakeTimers();
  let visible: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible);
  sessionStorage.setItem("ahub.operation.visibility", pending.operationId);
  let old!: (value: HubOperation) => void;
  let fresh!: (value: HubOperation) => void;
  const get = vi
    .spyOn(api, "operation")
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          old = done;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          fresh = done;
        }),
    );
  const success = vi.fn();
  const { result, unmount } = renderHook(() => useHubOperation("visibility", success));
  visible = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(get.mock.calls[0]![1]?.aborted).toBe(true);
  act(() => result.current.check());
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(get).toHaveBeenCalledTimes(1);
  expect(result.current.busy).toBe(true);
  expect(result.current.error).toBeNull();
  visible = "visible";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(get).toHaveBeenCalledTimes(2);
  await act(async () => old({ ...pending, status: "succeeded" }));
  act(() => {
    result.current.check();
    result.current.check();
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(success).not.toHaveBeenCalled();
  await act(async () => fresh({ ...pending, status: "succeeded" }));
  expect(success).toHaveBeenCalledOnce();
  expect(result.current.busy).toBe(false);
  unmount();
});

it("preserves a submission received while hidden and immediately queries when visible", async () => {
  vi.useFakeTimers();
  let visible: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible);
  let resolve!: (value: HubOperation) => void;
  const submit = vi.fn(
    () =>
      new Promise<HubOperation>((done) => {
        resolve = done;
      }),
  );
  const get = vi.spyOn(api, "operation").mockResolvedValue(pending);
  const { result, unmount } = renderHook(() => useHubOperation("hidden-submit", vi.fn()));
  let submitting!: Promise<void>;
  act(() => {
    submitting = result.current.start(submit);
  });
  visible = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => {
    resolve(pending);
    await submitting;
  });
  expect(sessionStorage.getItem("ahub.operation.hidden-submit")).toBe(pending.operationId);
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(get).not.toHaveBeenCalled();
  expect(result.current.busy).toBe(true);
  visible = "visible";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(get).toHaveBeenCalledOnce();
  unmount();
});

it("preserves query errors while hidden and resumes only retryable statuses", async () => {
  for (const status of [403, 503]) {
    try {
      vi.useFakeTimers();
      let visible: DocumentVisibilityState = "visible";
      vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible);
      sessionStorage.setItem("ahub.operation.hidden-error", pending.operationId);
      const get = vi
        .spyOn(api, "operation")
        .mockRejectedValueOnce(new ApiClientError(status, "error", "query failed"))
        .mockResolvedValue(pending);
      const { result, unmount } = renderHook(() => useHubOperation("hidden-error", vi.fn()));
      await flush();
      visible = "hidden";
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      await act(async () => vi.advanceTimersByTimeAsync(60000));
      expect(get).toHaveBeenCalledOnce();
      expect(result.current.error).toBe("query failed");
      expect(result.current.busy).toBe(true);
      visible = "visible";
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      expect(get).toHaveBeenCalledTimes(status === 503 ? 2 : 1);
      unmount();
    } finally {
      resetClientTestState();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  }
});
