import { act, cleanup } from "@testing-library/react/pure";
import { vi } from "vitest";

import { resetBrowserStorageForTests } from "../../src/client/state/browser-storage";
import { resetPreferencesForTests } from "../../src/client/state/preferences";

export function resetClientTestState(): void {
  cleanup();
  if (typeof window.localStorage?.clear === "function") window.localStorage.clear();
  window.sessionStorage.clear();
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  window.history.replaceState(null, "", "/");
  resetBrowserStorageForTests();
  resetPreferencesForTests();
}

export async function flushClientTimers(): Promise<void> {
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
