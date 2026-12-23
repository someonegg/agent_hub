import { useEffect, useRef, useState } from "react";

import type { InteractionKey } from "../../shared/api-contract";

import { api } from "../api/client";
import { messageFor } from "./request-errors";

export function useSessionInteraction(sessionId: string) {
  const [pendingOperation, setPendingOperation] = useState<"send" | null>(null);
  const [errorDetail, setErrorDetail] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const writing = useRef(false);

  const act = async (
    operation: () => Promise<void>,
    { reportError = true }: { reportError?: boolean } = {},
  ) => {
    if (!mounted.current || writing.current)
      throw new Error("An interaction is already in progress.");
    writing.current = true;
    setPendingOperation("send");
    if (reportError) setError(null);
    try {
      await operation();
    } catch (reason) {
      if (reportError && mounted.current) {
        setErrorDetail(reason);
        setError(messageFor(reason));
      }
      throw reason;
    } finally {
      writing.current = false;
      if (mounted.current) {
        setPendingOperation(null);
      }
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return {
    pendingOperation,
    error,
    errorDetail: error === null ? null : errorDetail,
    clearError: () => setError(null),
    sendMessage: (message: string, options?: { reportError?: boolean }) =>
      act(() => api.sendMessage(sessionId, message), options),
    sendTerminalKeys: (keys: readonly InteractionKey[]) =>
      act(() => api.sendKeys(sessionId, keys), { reportError: false }),
  };
}
