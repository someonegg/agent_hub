import { afterEach, vi } from "vitest";

import { runCleanups } from "./helpers/cleanup.js";
import { cleanupTempDirectories } from "./helpers/temp-directories.js";

afterEach(async () => {
  try {
    await runCleanups();
  } finally {
    await cleanupTempDirectories();
  }
});
// Node-only suites do not need the DOM matchers or React renderer.
if (typeof window !== "undefined") {
  // jsdom has no scrolling implementation; keep scroll-container interactions observable.
  HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
    this.scrollTop = typeof options === "number" ? (y ?? 0) : (options?.top ?? this.scrollTop);
  };
  await import("@testing-library/jest-dom/vitest");
  const { cleanup } = await import("@testing-library/react/pure");
  const { resetPreferencesForTests } = await import("../src/client/state/preferences");
  afterEach(() => {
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
    resetPreferencesForTests();
  });
}
afterEach(() => vi.useRealTimers());

if (typeof HTMLDialogElement !== "undefined") {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
}
