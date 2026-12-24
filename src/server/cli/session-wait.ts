import type { HubOperation, SessionMessagesResponse } from "../../shared/api-contract.js";
import { CommandError } from "./command-error.js";
import type { SessionClient } from "./session-client.js";

const pauseSessionPolling = (signal: AbortSignal, milliseconds = 500) =>
  new Promise<void>((accept, reject) => {
    if (signal.aborted) {
      reject(new Error("Command interrupted or timed out"));
      return;
    }
    const stop = () => {
      clearTimeout(wait);
      signal.removeEventListener("abort", stop);
      reject(new Error("Command interrupted or timed out"));
    };
    const wait = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      accept();
    }, milliseconds);
    signal.addEventListener("abort", stop, { once: true });
  });

export async function waitForOperation(
  operation: HubOperation,
  api: SessionClient["request"],
  signal: AbortSignal,
  observe: (operation: HubOperation) => void = () => {},
  pollIntervalMs = 500,
): Promise<HubOperation> {
  observe(operation);
  while (operation.status === "pending") {
    await pauseSessionPolling(signal, pollIntervalMs);
    operation = await api<HubOperation>(
      `/api/v1/operations/${encodeURIComponent(operation.operationId)}`,
    );
    observe(operation);
  }
  if (operation.status === "unknown")
    throw new CommandError(
      "operation_result_unknown",
      operation.error ?? "Operation result unknown; check the current session state.",
      2,
    );
  if (operation.status !== "succeeded")
    throw new CommandError(
      "operation_failed",
      operation.error ?? "Operation failed; check the server diagnostics.",
    );
  return operation;
}

export async function waitForLaunch(
  sessionId: string | null | undefined,
  api: SessionClient["request"],
  signal: AbortSignal,
  pollIntervalMs = 500,
): Promise<string | null> {
  if (!sessionId) throw new Error("Launch response has no session");
  for (;;) {
    const observed = await api<SessionMessagesResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages?limit=1`,
    );
    if (
      observed.session.status === "live" &&
      observed.interaction.supported &&
      observed.interaction.state === "connected" &&
      observed.interaction.activity === "idle"
    )
      return observed.session.sourceId ?? null;
    await pauseSessionPolling(signal, pollIntervalMs);
  }
}
