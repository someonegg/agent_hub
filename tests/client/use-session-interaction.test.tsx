import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { api, ApiClientError } from "../../src/client/api/client";
import { SessionInteraction } from "../../src/client/components/SessionInteraction";
import { useSessionInteraction } from "../../src/client/state/use-session-interaction";
import { openComposer } from "./interaction-region.fixtures";

// @vitest-environment jsdom

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("session interaction state", () => {
  it("sends semantic key sequences through the unified client operation", async () => {
    const sendKeys = vi.spyOn(api, "sendKeys").mockResolvedValue(undefined);
    const { result } = renderHook(() => useSessionInteraction("session-a"));

    await act(async () => result.current.sendTerminalKeys(["interrupt", "space", "left"]));

    expect(sendKeys).toHaveBeenCalledWith("session-a", ["interrupt", "space", "left"]);
    expect(result.current.pendingOperation).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("ignores completion from the session that was active before a switch", async () => {
    const sessionA = deferred();
    const sessionB = deferred();
    vi.spyOn(api, "sendMessage").mockImplementation((sessionId) =>
      sessionId === "session-a" ? sessionA.promise : sessionB.promise,
    );
    const { rerender } = render(<SessionInteraction sessionId="session-a" />);
    const send = (message: string) => {
      fireEvent.change(openComposer(), {
        target: { value: message },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    };
    send("first");
    rerender(<SessionInteraction sessionId="session-b" />);
    send("second");
    expect(api.sendMessage).toHaveBeenCalledWith("session-a", "first");
    expect(api.sendMessage).toHaveBeenCalledWith("session-b", "second");
    await act(async () =>
      sessionA.reject(new ApiClientError(409, "message_not_submitted", "session A failed")),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    await act(async () => sessionB.resolve());
    expect(screen.getByRole("textbox", { name: "Message to agent" })).toHaveValue("");
  });
});

it("serializes terminal writes without clearing or replacing composer errors", async () => {
  vi.spyOn(api, "sendMessage").mockRejectedValue(new Error("send failed"));
  const pending = deferred();
  vi.spyOn(api, "sendKeys").mockReturnValue(pending.promise);
  const { result } = renderHook(() => useSessionInteraction("a"));
  await act(async () => {
    await result.current.sendMessage("hello").catch(() => undefined);
  });
  let write!: Promise<void>;
  act(() => {
    write = result.current.sendTerminalKeys(["up"]);
  });
  const failure = write.catch(() => undefined);
  expect(result.current.pendingOperation).toBe("send");
  await expect(result.current.sendMessage("again")).rejects.toThrow("already in progress");
  expect(result.current.error).toBe("send failed");
  await act(async () => {
    pending.reject(new Error("key failed"));
    await failure;
  });
  expect(result.current.error).toBe("send failed");
  expect(result.current.pendingOperation).toBeNull();
});
