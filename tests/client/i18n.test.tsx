// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiClientError } from "../../src/client/api/client";
import { AttachCommand } from "../../src/client/components/AttachCommand";
import { MessageItem } from "../../src/client/components/MessageItem";
import { RequestError } from "../../src/client/components/RequestError";
import { Settings } from "../../src/client/components/Settings";
import { settings as settingsEn } from "../../src/client/i18n/locales/en";
import { settings as settingsZh } from "../../src/client/i18n/locales/zh-CN";
import { LocalizedError } from "../../src/client/i18n/localized-error";
import { en, settingsZhTW, zh, zhTW } from "../../src/client/i18n/messages";
import { partitionMessages } from "../../src/client/i18n/namespaces";
import { updatePreferences } from "../../src/client/state/preferences";
import { mockLocalStorage } from "./mock-local-storage";

beforeEach(() => {
  mockLocalStorage();
});

afterEach(() => {
  mockLocalStorage();
  act(() =>
    updatePreferences({
      language: "en",
      defaultAgent: "",
      theme: "mist",
      permissionMode: "default",
    }),
  );
  vi.unstubAllGlobals();
});

describe("language preferences", () => {
  it("switches mounted settings to Chinese and persists without a reload", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    updatePreferences({ language: "en" });
    render(<Settings agents={[]} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Language", hidden: true }), {
      target: { value: "zh-CN" },
    });
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(screen.getByRole("combobox", { name: "语言", hidden: true })).toHaveValue("zh-CN");
    expect(JSON.parse(localStorage.getItem("ahub.preferences.v1")!).language).toBe("zh-CN");
  });
});

it("keeps old settings and rejects invalid persisted language values", () => {
  const stored = JSON.stringify({ language: "fr", theme: "warm", permissionMode: "default" });
  vi.stubGlobal("localStorage", { getItem: () => stored });
  window.dispatchEvent(new StorageEvent("storage", { key: "ahub.preferences.v1" }));
  expect(document.documentElement.lang).toBe("en");
  expect(document.documentElement.dataset.theme).toBe("warm");
});

it("continues switching when storage is unavailable", () => {
  vi.stubGlobal("localStorage", {
    setItem: () => {
      throw new Error("blocked");
    },
  });
  updatePreferences({ language: "en" });
  render(<Settings agents={[]} />);
  fireEvent.change(screen.getByRole("combobox", { name: "Language", hidden: true }), {
    target: { value: "zh-CN" },
  });
  expect(screen.getByRole("combobox", { name: "语言", hidden: true })).toHaveValue("zh-CN");
});

it("updates mounted controls when another tab selects Chinese", () => {
  updatePreferences({ language: "en" });
  render(<Settings agents={[]} />);
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ language: "zh-CN" }) });
  act(() => window.dispatchEvent(new StorageEvent("storage", { key: "ahub.preferences.v1" })));
  expect(screen.getByRole("combobox", { name: "语言", hidden: true })).toHaveValue("zh-CN");
});

it("translates memoized labels while keeping conversation content intact", () => {
  updatePreferences({ language: "en" });
  const markdown = "Keep this English sentence and /original/path unchanged.";
  render(
    <MessageItem
      item={{
        id: "language-message",
        kind: "message",
        role: "assistant",
        phase: "response",
        itemType: null,
        ordinal: 0,
        timestamp: null,
        markdown,
      }}
    />,
  );
  expect(screen.getByText(/Assistant response/)).toBeInTheDocument();
  act(() => updatePreferences({ language: "zh-CN" }));
  expect(screen.getByText(/助手回复/)).toBeInTheDocument();
  expect(screen.getByText(markdown)).toBeInTheDocument();
});

it("translates an existing clipboard notification without rerunning the action", async () => {
  updatePreferences({ language: "en" });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<AttachCommand command="tmux attach -t original" />);
  fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
  expect(await screen.findByText("Copied")).toBeInTheDocument();
  act(() => updatePreferences({ language: "zh-CN" }));
  expect(screen.getByText("已复制")).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledExactlyOnceWith("tmux attach -t original");
});

it("keeps dictionaries complete with matching interpolation parameters", () => {
  const placeholders = (text: string) =>
    [...text.matchAll(/\{\{(\w+)(?:, number)?\}\}/g)].map((match) => match[1]).sort();
  for (const [locale, messages, settingsMessages] of [
    ["zh-CN", zh, settingsZh],
    ["zh-TW", zhTW, settingsZhTW],
  ] as const) {
    expect(Object.keys(messages).sort(), locale).toEqual(Object.keys(en).sort());
    expect(Object.keys(settingsMessages).sort(), locale).toEqual(Object.keys(settingsEn).sort());
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(messages[key].trim(), `${locale}:${key}`).not.toBe("");
      expect(placeholders(messages[key]), `${locale}:${key}`).toEqual(placeholders(en[key]));
    }
  }
});

it("partitions every English message into exactly one namespace", () => {
  const namespaced = Object.values(partitionMessages(en)).flatMap((group) => Object.keys(group));
  expect(namespaced.sort()).toEqual(Object.keys(en).sort());
});

it("translates an existing local error from its key", () => {
  updatePreferences({ language: "en" });
  render(<RequestError error={new LocalizedError("foldersAreNotSupported")} />);
  expect(screen.getByText("Folders are not supported")).toBeInTheDocument();
  act(() => updatePreferences({ language: "zh-CN" }));
  expect(screen.getByText("不支持文件夹")).toBeInTheDocument();
});

it("shows runtime names in default agent options and stores only the nickname", () => {
  act(() => updatePreferences({ language: "en", defaultAgent: "" }));
  render(
    <Settings
      agents={[
        { nickname: "work", runtimeName: "Codex" },
        { nickname: "personal", runtimeName: "Claude Code" },
      ]}
    />,
  );
  expect(screen.getByRole("option", { name: "work · Codex", hidden: true })).toHaveValue("work");
  expect(screen.getByRole("option", { name: "personal · Claude Code", hidden: true })).toHaveValue(
    "personal",
  );
  const select = screen.getByRole("combobox", { name: "Default Agent", hidden: true });
  fireEvent.change(select, { target: { value: "personal" } });
  expect(select).toHaveValue("personal");
});

it("localizes known API error codes without leaking server text", () => {
  const detail = "Untranslated server diagnostic";
  for (const [code, key] of [
    ["message_not_submitted", "messageNotSubmitted"],
    ["operation_result_unknown", "operationResultUnknown"],
  ] as const) {
    updatePreferences({ language: "en" });
    const { container, unmount } = render(
      <RequestError error={new ApiClientError(409, code, detail)} />,
    );
    expect(container, code).toHaveTextContent(en[key]);
    expect(container, code).not.toHaveTextContent(detail);
    act(() => updatePreferences({ language: "zh-CN" }));
    expect(container.textContent, code).toBe(zh[key]);
    act(() => updatePreferences({ language: "zh-TW" }));
    expect(container.textContent, code).toBe(zhTW[key]);
    unmount();
  }
});

it("preserves native diagnostics for unknown errors", () => {
  updatePreferences({ language: "zh-CN" });
  render(<RequestError error={new ApiClientError(500, "native_failure", "native diagnostic")} />);
  expect(screen.getByText("native diagnostic")).toBeInTheDocument();
  expect(screen.getByText(/本地 Hub 无法完成请求/)).toBeInTheDocument();
});
