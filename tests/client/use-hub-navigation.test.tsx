// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SessionListResponse } from "../../src/shared/api-contract";

import { navigateNode } from "../../src/client/node-path";
import { browserStorage } from "../../src/client/state/browser-storage";
import { useHubNavigation, useSessionRoute } from "../../src/client/state/use-hub-navigation";
import { listBody, OTHER_SESSION_ID, SESSION_ID } from "./session.fixtures";

function useNavigation(list: SessionListResponse | null) {
  return useHubNavigation(list, useSessionRoute());
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/app/");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("debounces sidebar scroll saves and flushes pending positions when hidden or unmounted", () => {
  vi.useFakeTimers();
  const save = vi.spyOn(browserStorage, "setItem");
  const { result, unmount } = renderHook(() => useNavigation(listBody));
  const element = document.createElement("nav");
  vi.spyOn(element, "getClientRects").mockReturnValue([{ height: 100 }] as unknown as DOMRectList);
  const storedScroll = () => JSON.parse(browserStorage.getItem("ahub.navigation")!).scroll;
  save.mockClear();
  try {
    element.scrollTop = 100;
    act(() => result.current.persistScroll(element));
    act(() => vi.advanceTimersByTime(200));
    element.scrollTop = 200;
    act(() => result.current.persistScroll(element));
    act(() => vi.advanceTimersByTime(200));
    expect(save).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(50));
    expect(save).toHaveBeenCalledTimes(1);
    expect(storedScroll()).toBe(200);

    element.scrollTop = 300;
    act(() => result.current.persistScroll(element));
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(storedScroll()).toBe(300);
    hidden.mockRestore();

    element.scrollTop = 400;
    act(() => result.current.persistScroll(element));
    unmount();
    expect(storedScroll()).toBe(400);
    expect(save).toHaveBeenCalledTimes(3);
    act(() => vi.runOnlyPendingTimers());
    expect(save).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
    save.mockRestore();
    vi.useRealTimers();
  }
});

it("expands a directly opened session once its catalog arrives, and allows manual collapse", () => {
  window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
  const { result, rerender } = renderHook(
    ({ list }: { list: SessionListResponse | null }) => useNavigation(list),
    { initialProps: { list: null as SessionListResponse | null } },
  );
  expect(result.current.navigation.expanded).toEqual([]);
  rerender({ list: listBody });
  expect(result.current.navigation.expanded).toEqual(["/project/reader"]);
  act(() => result.current.toggleProject("/project/reader"));
  rerender({ list: { ...listBody, revision: "b".repeat(43) } });
  expect(result.current.navigation.expanded).toEqual([]);
});

it("expands a new destination when it appears in a later catalog snapshot", () => {
  const { result, rerender } = renderHook(({ list }) => useNavigation(list), {
    initialProps: { list: listBody },
  });
  act(() => result.current.navigate(OTHER_SESSION_ID));
  expect(result.current.navigation.expanded).toEqual([]);
  rerender({
    list: {
      ...listBody,
      sessions: [...listBody.sessions, { ...listBody.sessions[0]!, id: OTHER_SESSION_ID }],
    },
  });
  expect(result.current.navigation.expanded).toEqual(["/project/reader"]);
});

it("opens the session project without closing other projects", () => {
  const list: SessionListResponse = {
    ...listBody,
    projects: [...listBody.projects, { directory: "/project/worktree" }],
    sessions: [
      ...listBody.sessions,
      {
        ...listBody.sessions[0]!,
        id: OTHER_SESSION_ID,
        projectDirectory: "/project/worktree",
      },
    ],
  };
  const { result } = renderHook(() => useNavigation(list));
  act(() => result.current.toggleProject("other"));
  act(() => result.current.navigate(OTHER_SESSION_ID));
  expect(result.current.navigation.expanded).toEqual(["other", "/project/worktree"]);
});

it("reopens the destination project on browser history navigation", () => {
  const { result } = renderHook(() => useNavigation(listBody));
  act(() => result.current.navigate(SESSION_ID));
  act(() => result.current.toggleProject("/project/reader"));
  act(() => result.current.navigate(null));
  expect(result.current.navigation.expanded).toEqual([]);
  act(() => {
    window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(result.current.navigation.expanded).toEqual(["/project/reader"]);
});

it("expands Unknown project for sessions without an associated project", () => {
  const list: SessionListResponse = {
    ...listBody,
    sessions: [{ ...listBody.sessions[0]!, projectDirectory: null }],
  };
  const { result } = renderHook(() => useNavigation(list));
  act(() => result.current.navigate(SESSION_ID));
  expect(result.current.navigation.expanded).toEqual(["unknown"]);
});

it("replaces desktop session and node destinations without adding history", () => {
  const { result } = renderHook(() => useNavigation(listBody));
  const length = history.length;
  act(() => result.current.navigate(SESSION_ID));
  act(() => result.current.navigate(OTHER_SESSION_ID));
  expect(result.current.sessionId).toBe(OTHER_SESSION_ID);
  act(() => navigateNode("/app/nodes/Remote/"));
  expect(location.pathname).toBe("/app/nodes/Remote/");
  expect(history.length).toBe(length);
});

it("keeps one mobile list behind a deep link across remounts and session changes", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const home = "/app/nodes/Remote/";
  const url = `${home}sessions/${SESSION_ID}?view=full#turn`;
  history.replaceState(null, "", url);
  const push = vi.spyOn(history, "pushState");
  renderHook(() => useNavigation(listBody)).unmount();
  const { result } = renderHook(() => useNavigation(listBody));
  expect(location.href).toBe(new URL(url, location.origin).href);
  act(() => result.current.navigate(OTHER_SESSION_ID));
  expect(push).toHaveBeenCalledTimes(1);
  async function traverse(action: () => void) {
    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      action();
      await popped;
    });
  }
  async function back(expectedHome = home, action = () => history.back()) {
    await traverse(action);
    expect(location.pathname).toBe(expectedHome);
    expect(history.state).toBeNull();
    expect(result.current.sessionId).toBeNull();
  }
  await back();
  act(() => result.current.navigate(SESSION_ID));
  expect(push).toHaveBeenCalledTimes(2);
  await back(home, () => result.current.navigate(null));

  act(() => result.current.navigate(SESSION_ID));
  const otherHome = "/app/nodes/Other/";
  act(() => navigateNode(`${otherHome}sessions/${OTHER_SESSION_ID}`));
  expect(result.current.sessionId).toBe(OTHER_SESSION_ID);
  await back(otherHome);

  act(() => navigateNode(home));
  await traverse(() => history.forward());
  expect(result.current.sessionId).toBe(OTHER_SESSION_ID);
  await back(otherHome);

  act(() => result.current.navigate(SESSION_ID));
  await back(home, () => {
    result.current.navigate(null);
    navigateNode(home);
  });
});
