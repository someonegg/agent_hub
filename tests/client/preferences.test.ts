// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { navigateNode } from "../../src/client/node-path";
import { updatePreferences, usePreferences } from "../../src/client/state/preferences";
import { mockLocalStorage } from "./mock-local-storage";

it.each(["unavailable", "write-failure"])(
  "preserves tab preferences across nodes with %s storage",
  (mode) => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const storage = mockLocalStorage();
    const key = "ahub.preferences.v1";
    localStorage.setItem(key, JSON.stringify({ language: "en", theme: "cold" }));
    localStorage.setItem(`${key}.node.local`, JSON.stringify({ defaultAgent: "old" }));
    const fail = () => {
      throw new Error("Storage unavailable");
    };
    const { result } = renderHook(usePreferences);
    const check = () => {
      act(() => navigateNode("/app/nodes/local/"));
      act(() =>
        updatePreferences({ language: "zh-TW", theme: "warm", defaultAgent: "local-agent" }),
      );
      act(() => navigateNode("/app/nodes/remote/"));
      expect(result.current).toMatchObject({ language: "zh-TW", theme: "warm", defaultAgent: "" });
      act(() => updatePreferences({ defaultAgent: "remote-agent" }));
      act(() => navigateNode("/app/nodes/local/"));
      expect(result.current).toMatchObject({
        language: "zh-TW",
        theme: "warm",
        defaultAgent: "local-agent",
      });
      act(() => navigateNode("/app/nodes/remote/"));
      expect(result.current.defaultAgent).toBe("remote-agent");
    };
    storage.setItem.withImplementation(fail, () => {
      if (mode === "unavailable") storage.getItem.withImplementation(fail, check);
      else check();
    });
  },
);

it("persists new preferences over invalid JSON and falls back unknown themes to cold", () => {
  mockLocalStorage();
  const key = "ahub.preferences.v1";
  localStorage.setItem(key, "{broken");
  updatePreferences({ language: "zh-TW", theme: "warm" });
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
    language: "zh-TW",
    theme: "warm",
  });
  expect(document.documentElement.dataset.theme).toBe("warm");
  localStorage.setItem(key, JSON.stringify({ theme: "unknown" }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(document.documentElement.dataset.theme).toBe("cold");
});
