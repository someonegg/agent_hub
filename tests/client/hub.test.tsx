import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HubOperation, SessionListResponse } from "../../src/shared/api-contract";

import * as client from "../../src/client/api/client";
import { api, ApiClientError } from "../../src/client/api/client";
import { App } from "../../src/client/App";
import { navigateNode } from "../../src/client/node-path";
import { browserStorage } from "../../src/client/state/browser-storage";
import { baseSession, firstPage, listBody, OTHER_SESSION_ID, SESSION_ID } from "./session.fixtures";

// @vitest-environment jsdom

const archiveId = "archivedabcdefghijklmnop";
const catalog: SessionListResponse = {
  ...listBody,
  sessions: [
    ...listBody.sessions,
    {
      ...listBody.sessions[0]!,
      id: archiveId,
      title: "Archived trace",
      status: "archived" as const,
    },
  ],
};
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
};
beforeEach(() => {
  sessionStorage.clear();
  browserStorage.setItem(
    "ahub.navigation",
    JSON.stringify({ includeArchived: false, expanded: ["/project/reader"], scroll: 0 }),
  );
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(api, "sessions")
    .mockResolvedValueOnce(catalog)
    .mockImplementation(() => new Promise(() => {}));
  vi.spyOn(api, "messages").mockImplementation(async (id, query) =>
    query.wait
      ? new Promise(() => {})
      : {
          ...firstPage,
          session: {
            ...baseSession,
            id,
            status: "archived" as const,
            title:
              id === OTHER_SESSION_ID
                ? "Another trace"
                : id === archiveId
                  ? "Archived trace"
                  : baseSession.title,
          },
        },
  );
});
describe("unified hub", () => {
  it("keeps catalog errors visible with retry status matching HTTP status", async () => {
    for (const status of [503, 400]) {
      try {
        window.history.replaceState(null, "", "/app/");
        vi.mocked(api.sessions)
          .mockReset()
          .mockRejectedValueOnce(
            new ApiClientError(status, "request_failed", "Catalog unavailable"),
          )
          .mockImplementation(() => new Promise(() => {}));
        render(<App />);
        await flush();
        const alert = screen.getByRole("alert");
        expect(within(alert).queryByText("Automatically retrying…") !== null).toBe(status === 503);
        expect(api.sessions).toHaveBeenCalledTimes(1);
      } finally {
        cleanup();
        sessionStorage.clear();
        window.history.replaceState(null, "", "/");
      }
    }
  });

  it("offers a home link below a missing session error without redirecting automatically", async () => {
    window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
    vi.mocked(api.messages).mockRejectedValue(
      new ApiClientError(404, "session_not_found", "Session missing"),
    );
    render(<App />);
    await flush();

    const error = screen.getByRole("alert");
    expect(error).toHaveTextContent("Session not found");
    const link = screen.getByRole("link", { name: "Back to home" });
    expect(link).toHaveAttribute("href", "/app/");
    expect(error.nextElementSibling).toBe(link);
    expect(window.location.pathname).toBe(`/app/sessions/${SESSION_ID}`);
    expect(screen.queryByRole("button", { name: "Retry opening session" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry session deletion/ })).toBeNull();

    fireEvent.click(link);
    await flush();
    expect(window.location.pathname).toBe("/app/");
    expect(
      screen.getByRole("heading", { name: "Select a session from the sidebar" }),
    ).toBeInTheDocument();
  });

  it("keeps retry available for other session loading errors", async () => {
    window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
    vi.mocked(api.messages).mockRejectedValueOnce(
      new ApiClientError(500, "internal_error", "Load failed"),
    );
    render(<App />);
    await flush();

    expect(screen.getByRole("alert")).toHaveTextContent("Could not load session");
    expect(screen.queryByRole("link", { name: "Back to home" })).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry opening session" });
    expect(screen.getByRole("alert")).toContainElement(retry);
    fireEvent.click(retry);
    await flush();
    expect(screen.getByRole("heading", { name: "Reader work" })).toBeInTheDocument();
  });

  it("respects creation dialog dismissal on completion", async () => {
    for (const dismiss of [null, "button", "escape"] as const) {
      let createSpy: ReturnType<typeof vi.spyOn> | undefined;
      let query: ReturnType<typeof vi.spyOn> | undefined;
      try {
        sessionStorage.clear();
        browserStorage.setItem(
          "ahub.navigation",
          JSON.stringify({ includeArchived: false, expanded: ["/project/reader"], scroll: 0 }),
        );
        window.history.replaceState(null, "", "/");
        vi.mocked(api.sessions)
          .mockReset()
          .mockResolvedValueOnce({
            ...catalog,
            sessions: [
              ...catalog.sessions,
              { ...listBody.sessions[0]!, id: OTHER_SESSION_ID, status: "archived" },
            ],
          });
        vi.useFakeTimers();
        const pending: HubOperation = {
          phase: null,
          attachCommand: null,
          operationId: "create-op",
          type: "create",
          status: "pending",
          sessionId: null,
          error: null,
          createdAt: "2026-10-16T00:00:00Z",
          updatedAt: "2026-10-16T00:00:00Z",
        };
        createSpy = vi.spyOn(api, "createSession").mockResolvedValue(pending);
        query = vi.spyOn(api, "operation").mockResolvedValue({
          ...pending,
          status: "succeeded",
          sessionId: OTHER_SESSION_ID,
        });
        render(<App />);
        await flush();
        fireEvent.click(screen.getByRole("button", { name: "New session in reader" }));
        fireEvent.click(screen.getByRole("button", { name: "Create session" }));
        fireEvent.click(screen.getByRole("button", { name: /^reader.*1/ }));
        await flush();
        if (dismiss) {
          if (dismiss === "escape") {
            fireEvent(
              screen.getByRole("dialog", { name: "New session" }),
              new Event("cancel", { cancelable: true }),
            );
          } else {
            fireEvent.click(screen.getByRole("button", { name: "Close new session" }));
          }
          fireEvent.click(screen.getByRole("button", { name: /^reader.*1/ }));
          fireEvent.click(screen.getByRole("link", { name: /Reader work/ }));
          await flush();
          fireEvent.click(screen.getByRole("button", { name: /^reader.*1/ }));
        }
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        if (dismiss) {
          expect(query).not.toHaveBeenCalled();
          expect(window.location.pathname).toBe(`/app/sessions/${SESSION_ID}`);
          expect(screen.getByRole("heading", { name: "Reader work" })).toBeInTheDocument();
        } else {
          expect(screen.getByRole("button", { name: /^reader.*1/ })).toHaveAttribute(
            "aria-expanded",
            "true",
          );
          expect(window.location.pathname).toBe(`/app/sessions/${OTHER_SESSION_ID}`);
          expect(screen.getByRole("heading", { name: "Another trace" })).toBeInTheDocument();
        }
        expect(screen.queryByRole("link", { name: "Open session" })).toBeNull();
      } finally {
        cleanup();
        vi.useRealTimers();
        createSpy?.mockRestore();
        query?.mockRestore();
        sessionStorage.clear();
        window.history.replaceState(null, "", "/");
      }
    }
  });
  it("expands the destination project when following the bound-session link", async () => {
    vi.mocked(api.sessions)
      .mockReset()
      .mockResolvedValueOnce({
        ...catalog,
        sessions: [
          ...catalog.sessions,
          { ...listBody.sessions[0]!, id: OTHER_SESSION_ID, projectDirectory: "/destination" },
        ],
        projects: [...catalog.projects, { directory: "/destination" }],
      });
    window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
    vi.mocked(api.messages).mockImplementation(async (id, query) =>
      query.wait
        ? new Promise(() => {})
        : {
            ...firstPage,
            session: { ...baseSession, id },
            interaction: {
              supported: true,
              state: "superseded",
              activity: null,
              supersededBySessionId: OTHER_SESSION_ID,
              attachCommand: null,
            },
          },
    );
    render(<App />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /^reader.*1/ }));
    expect(screen.getByRole("button", { name: /^reader.*1/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    fireEvent.click(screen.getByRole("link", { name: "Go to bound session" }));
    await flush();
    expect(window.location.pathname).toBe(`/app/sessions/${OTHER_SESSION_ID}`);
    expect(screen.getByRole("button", { name: /^destination.*1/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("opens no session on the home page, toggles archived records, and retains navigation through history", async () => {
    render(<App />);
    await flush();
    const nav = screen.getByRole("navigation", { name: "Projects and sessions" });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: /Another trace/ })).not.toBeInTheDocument();
    expect(api.messages).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show archived sessions" }));
    expect(within(nav).getAllByRole("link")).toHaveLength(2);
    fireEvent.click(within(nav).getByRole("link", { name: /Reader work/ }));
    await flush();
    expect(window.location.pathname).toBe(`/app/sessions/${SESSION_ID}`);
    expect(screen.getByRole("heading", { name: "Reader work" })).toBeInTheDocument();
    expect(
      within(document.querySelector(".hub-topbar")!).getByRole("button", {
        name: "Session management",
      }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back to list/ }));
    await flush();
    expect(window.location.pathname).toBe("/app/");
    expect(screen.getByRole("button", { name: "Show archived sessions" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    act(() => {
      window.history.replaceState(null, "", `/app/sessions/${archiveId}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await flush();
    expect(screen.getByRole("heading", { name: "Archived trace" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show archived sessions" }));
    expect(within(nav).queryByRole("link", { name: /Archived trace/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Archived trace" })).toBeInTheDocument();
  });

  it("uses project-prefilled creation dialogs and persists collapsed projects", async () => {
    render(<App />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "New session in reader" }));
    const dialog = screen.getByRole("dialog", { name: "New session" });
    expect(within(dialog).getByRole("combobox", { name: "Project directory" })).toHaveValue(
      "/project/reader",
    );
    expect(within(dialog).getByRole("heading", { name: "New session" })).toHaveFocus();
    expect(within(dialog).queryByRole("listbox")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    fireEvent.focus(within(dialog).getByRole("combobox", { name: "Project directory" }));
    expect(
      within(dialog).queryByRole("textbox", { name: "Directory path" }),
    ).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Project directory"), {
      target: { value: "custom" },
    });
    fireEvent.change(within(dialog).getByLabelText("Directory path"), {
      target: { value: "/new/project" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close new session" }));
    fireEvent.click(screen.getByRole("button", { name: "New session in reader" }));
    const reopened = screen.getByRole("dialog", { name: "New session" });
    expect(within(reopened).getByRole("heading", { name: "New session" })).toHaveFocus();
    expect(within(reopened).getByLabelText("Project directory")).toHaveValue("/project/reader");
    expect(
      within(reopened).queryByRole("textbox", { name: "Directory path" }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(reopened).getByRole("button", { name: "Close new session" }));
    fireEvent.click(screen.getByRole("button", { name: /^reader.*1/ }));
    expect(screen.queryByRole("link", { name: /Reader work/ })).not.toBeInTheDocument();
    expect(JSON.parse(browserStorage.getItem("ahub.navigation")!).expanded).toEqual([]);
  });
});

describe("hub link entry points", () => {
  it("preserves modified session clicks and navigates on primary click", async () => {
    window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
    vi.mocked(api.sessions)
      .mockReset()
      .mockResolvedValueOnce({
        ...catalog,
        sessions: [
          ...catalog.sessions,
          { ...listBody.sessions[0]!, id: OTHER_SESSION_ID, title: "Another trace" },
        ],
      });
    render(<App />);
    await flush();
    const other = screen.getByRole("link", { name: /Another trace/ });
    expect(fireEvent.click(other, { metaKey: true })).toBe(true);
    expect(fireEvent.click(other, { button: 2 })).toBe(true);
    expect(window.location.pathname).toBe(`/app/sessions/${SESSION_ID}`);
    fireEvent.click(other);
    expect(window.location.pathname).toBe(`/app/sessions/${OTHER_SESSION_ID}`);
  });
});

it("feeds displayed session updatedAt back into sidebar ordering without refreshing the catalog", async () => {
  window.history.replaceState(null, "", "/app/");
  vi.mocked(api.sessions)
    .mockReset()
    .mockResolvedValueOnce({
      ...listBody,
      sessions: [
        { ...listBody.sessions[0]!, updatedAt: null },
        {
          ...listBody.sessions[0]!,
          id: "other",
          title: "Other session",
          updatedAt: "2026-07-28T10:30:00Z",
        },
      ],
    })
    .mockImplementation(() => new Promise(() => {}));
  render(<App />);
  await flush();
  const sidebar = screen.getByRole("complementary", { name: "Session list" });
  const order = () =>
    within(sidebar)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
  expect(order()).toEqual(["/app/sessions/other", `/app/sessions/${SESSION_ID}`]);
  fireEvent.click(within(sidebar).getByRole("link", { name: "Reader work" }));
  await flush();
  expect(order()).toEqual([`/app/sessions/${SESSION_ID}`, "/app/sessions/other"]);
  expect(
    within(sidebar)
      .getByRole("link", { name: /Reader work/ })
      .querySelector("time"),
  ).toHaveAttribute("datetime", baseSession.updatedAt);
  expect(api.sessions).toHaveBeenCalledTimes(3);
  expect(vi.mocked(api.sessions).mock.calls[2]?.[0]).toEqual({
    wait: true,
    revision: listBody.revision,
    sessionId: SESSION_ID,
  });
});

function multiAgentCatalog(): SessionListResponse {
  return {
    ...catalog,
    agents: [
      { nickname: "personal", runtimeName: "Codex" },
      { nickname: "work", runtimeName: "Claude Code" },
      { nickname: "empty", runtimeName: "Codex" },
    ],
    sessions: [
      ...catalog.sessions.map((session) => ({ ...session, agent: "personal" })),
      {
        ...catalog.sessions[0]!,
        id: "work-session",
        title: "Work trace",
        agent: "work",
      },
    ],
  };
}
it("aggregates and filters merged projects, remembers the agent and keeps a direct-linked reader open", async () => {
  window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
  vi.mocked(api.sessions)
    .mockReset()
    .mockResolvedValueOnce(multiAgentCatalog())
    .mockImplementation(() => new Promise(() => {}));
  render(<App />);
  await flush();
  const sidebar = screen.getByRole("complementary", { name: "Session list" });
  expect(within(sidebar).getByRole("link", { name: /Work trace/ })).toHaveTextContent("work");
  expect(within(sidebar).getAllByRole("button", { name: /reader, 2 sessions/ })).toHaveLength(1);
  const breadcrumb = screen.getByRole("button", { name: "Back to list" }).parentElement;
  expect(breadcrumb).toHaveTextContent(/^reader\/personal$/);
  expect(screen.queryByText("Agent: default")).not.toBeInTheDocument();
  expect(within(sidebar).getByRole("option", { name: "work · Claude Code" })).toHaveValue("work");
  expect(within(sidebar).getByRole("option", { name: "empty · Codex" })).toHaveValue("empty");
  fireEvent.change(screen.getByRole("combobox", { name: "Filter by agent" }), {
    target: { value: "work" },
  });
  expect(within(sidebar).queryByRole("link", { name: /Reader work/ })).not.toBeInTheDocument();
  expect(within(sidebar).getByRole("link", { name: /Work trace/ })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Reader work" })).toBeInTheDocument();
  expect(breadcrumb).toHaveTextContent(/^reader\/personal$/);
  expect(browserStorage.getItem("ahub.agent")).toBe("work");
  fireEvent.change(screen.getByRole("combobox", { name: "Filter by agent" }), {
    target: { value: "empty" },
  });
  expect(within(sidebar).getByText("No sessions yet")).toBeInTheDocument();
  fireEvent.click(within(sidebar).getByRole("button", { name: "New session" }));
  expect(screen.getByLabelText("Session agent")).toHaveValue("empty");
  expect(
    within(screen.getByLabelText("Session agent")).getByRole("option", {
      name: "work · Claude Code",
    }),
  ).toHaveValue("work");
});
it("ignores a removed agent filter and restores a valid stored filter", async () => {
  window.history.replaceState(null, "", "/app/");
  browserStorage.setItem("ahub.agent", "removed-source");
  vi.mocked(api.sessions)
    .mockReset()
    .mockResolvedValueOnce(multiAgentCatalog())
    .mockImplementation(() => new Promise(() => {}));
  const view = render(<App />);
  await flush();
  expect(screen.getByLabelText("Filter by agent")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Filter by agent"), { target: { value: "work" } });
  view.unmount();
  vi.mocked(api.sessions)
    .mockReset()
    .mockResolvedValueOnce(multiAgentCatalog())
    .mockImplementation(() => new Promise(() => {}));
  render(<App />);
  await flush();
  expect(screen.getByLabelText("Filter by agent")).toHaveValue("work");
});

it("preselects the default creation agent and respects an explicit agent filter", async () => {
  window.history.replaceState(null, "", "/app/");
  const list = multiAgentCatalog();
  list.agents[2] = { nickname: "default", runtimeName: "Codex" };
  vi.mocked(api.sessions)
    .mockReset()
    .mockResolvedValueOnce(list)
    .mockImplementation(() => new Promise(() => {}));
  render(<App />);
  await flush();
  fireEvent.click(screen.getAllByRole("button", { name: "New session" })[0]!);
  expect(screen.getByLabelText("Session agent")).toHaveValue(list.agents[0]!.nickname);
  fireEvent.change(screen.getByLabelText("Project directory"), { target: { value: "custom" } });
  fireEvent.change(screen.getByLabelText("Directory path"), { target: { value: "/project" } });
  const create = vi.spyOn(api, "createSession").mockRejectedValue(new Error("Test stopped"));
  fireEvent.click(screen.getByRole("button", { name: "Create session" }));
  await flush();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ agent: list.agents[0]!.nickname, projectDirectory: "/project" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close new session" }));
  fireEvent.change(screen.getByLabelText("Filter by agent"), { target: { value: "work" } });
  fireEvent.click(screen.getAllByRole("button", { name: "New session" })[0]!);
  expect(screen.getByLabelText("Session agent")).toHaveValue("work");
});

it("discards a late creation succeeded or rejected result after switching Nodes", async () => {
  for (const outcome of ["succeeded", "rejected"] as const) {
    let listNodesSpy: ReturnType<typeof vi.spyOn> | undefined;
    let create: ReturnType<typeof vi.spyOn> | undefined;
    let query: ReturnType<typeof vi.spyOn> | undefined;
    try {
      sessionStorage.clear();
      browserStorage.setItem(
        "ahub.navigation",
        JSON.stringify({ includeArchived: false, expanded: ["/project/reader"], scroll: 0 }),
      );
      listNodesSpy = vi
        .spyOn(client, "listNodes")
        .mockResolvedValue({ nodes: [{ id: "remote" }, { id: "local" }] });
      window.history.replaceState(null, "", "/app/nodes/local/");
      vi.mocked(api.sessions)
        .mockReset()
        .mockImplementation(async (query) =>
          query?.wait ? new Promise(() => {}) : multiAgentCatalog(),
        );
      let resolve!: (operation: HubOperation) => void;
      let reject!: (error: Error) => void;
      create = vi.spyOn(api, "createSession").mockReturnValue(
        new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        }),
      );
      query = vi.spyOn(api, "operation");
      render(<App multi />);
      await flush();
      const openForm = () => {
        fireEvent.click(screen.getAllByRole("button", { name: "New session" })[0]!);
        fireEvent.change(screen.getByLabelText("Project directory"), {
          target: { value: "custom" },
        });
        fireEvent.change(screen.getByLabelText("Directory path"), {
          target: { value: "/project" },
        });
      };
      openForm();
      fireEvent.click(screen.getByRole("button", { name: "Create session" }));
      act(() => navigateNode("/app/nodes/remote/"));
      act(() => navigateNode("/app/nodes/local/"));
      await flush();
      expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
      openForm();

      const result: HubOperation = {
        operationId: "create-op",
        type: "create",
        status: "succeeded",
        sessionId: OTHER_SESSION_ID,
        phase: null,
        attachCommand: null,
        error: null,
        createdAt: "2026-10-16T00:00:00Z",
        updatedAt: "2026-10-16T00:00:00Z",
      };
      vi.useFakeTimers();
      if (outcome === "rejected") reject(new Error("Creation response lost"));
      else resolve(result);
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(query).not.toHaveBeenCalled();
      expect(sessionStorage.getItem("ahub.operation.create.node.local")).toBeNull();
      expect(screen.getByRole("dialog", { name: "New session" })).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(window.location.pathname).toBe("/app/nodes/local/");
      create.mockResolvedValue({ ...result, status: "failed", error: "New submission failed" });
      fireEvent.click(screen.getByRole("button", { name: "Create session" }));
      await flush();
      expect(create.mock.calls[1]?.[0].requestId).not.toBe(create.mock.calls[0]?.[0].requestId);
    } finally {
      cleanup();
      vi.useRealTimers();
      listNodesSpy?.mockRestore();
      create?.mockRestore();
      query?.mockRestore();
      sessionStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  }
});

it("opens upload history in a new tab and restores the session after switching nodes", async () => {
  vi.spyOn(client, "listNodes").mockResolvedValue({ nodes: [{ id: "Remote" }, { id: "local" }] });
  window.history.replaceState(null, "", "/app/?tag=a%2Fb&tag=c+d#latest");
  render(<App multi />);
  await flush();
  expect(location.pathname + location.search + location.hash).toBe(
    "/app/nodes/Remote/?tag=a%2Fb&tag=c+d#latest",
  );
  const tabs = screen.getByRole("navigation", { name: "Nodes" });
  expect(within(tabs).getByRole("link", { name: "Remote" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  fireEvent.click(screen.getByRole("button", { name: /^reader, 1 sessions$/ }));
  fireEvent.click(screen.getByRole("link", { name: /^Reader work/ }));
  await flush();
  fireEvent.click(screen.getByText("Session information"));
  const historyLink = screen.getByRole("link", { name: "Upload history" });
  expect(historyLink).toHaveAttribute("href", `/nodes/Remote/uploads/${SESSION_ID}`);
  expect(historyLink).toHaveAttribute("target", "_blank");
  expect(location.pathname).toBe(`/app/nodes/Remote/sessions/${SESSION_ID}`);
  fireEvent.click(within(tabs).getByRole("link", { name: "local" }));
  expect(location.pathname).toBe("/app/nodes/local/");
  fireEvent.click(within(tabs).getByRole("link", { name: "Remote" }));
  expect(location.pathname).toBe(`/app/nodes/Remote/sessions/${SESSION_ID}`);
  expect(screen.queryByRole("heading", { name: "Upload history" })).not.toBeInTheDocument();
});

it("restores a node's catalog and messages while syncing from their saved cursors", async () => {
  vi.spyOn(client, "listNodes").mockResolvedValue({ nodes: [{ id: "local" }, { id: "Remote" }] });
  const suffix = `/sessions/${SESSION_ID}`;
  window.history.replaceState(null, "", `/app/nodes/local${suffix}`);
  const remoteList = { ...listBody, revision: "r".repeat(43) };
  const isLocal = () => location.pathname.startsWith("/app/nodes/local/");
  const sessionRequests = vi
    .mocked(api.sessions)
    .mockReset()
    .mockImplementation(async (query) => {
      if (query?.wait) return new Promise(() => {});
      return isLocal() ? listBody : remoteList;
    });
  const messageRequests = vi
    .mocked(api.messages)
    .mockReset()
    .mockImplementation(async (_id, query) => {
      if (query.after) return new Promise(() => {});
      const local = isLocal();
      const total = local ? 7 : 9;
      return {
        ...firstPage,
        total,
        items: Array.from({ length: total }, (_, index) => ({
          ...firstPage.items[0]!,
          id: `message-${index + 1}`,
          ordinal: index + 1,
        })),
        session: {
          ...baseSession,
          status: "archived",
          title: local ? "Local trace" : "Remote trace",
        },
      };
    });

  render(<App multi />);
  await flush();
  expect(screen.getByRole("heading", { name: "Local trace" })).toBeInTheDocument();

  sessionRequests.mockClear();
  messageRequests.mockClear();
  act(() => navigateNode(`/app/nodes/Remote${suffix}`));
  await flush();
  expect(screen.getByRole("heading", { name: "Remote trace" })).toBeInTheDocument();
  expect(sessionRequests.mock.calls[0]?.[0]).toEqual({ sessionId: SESSION_ID });
  expect(messageRequests.mock.calls[0]?.[1]).toEqual({ after: 0, limit: 500 });

  sessionRequests.mockClear();
  messageRequests.mockClear();
  act(() => navigateNode(`/app/nodes/local${suffix}`));
  expect(screen.getByRole("heading", { name: "Local trace" })).toBeInTheDocument();
  expect(sessionRequests.mock.calls[0]?.[0]).toEqual({
    wait: true,
    revision: listBody.revision,
    sessionId: SESSION_ID,
    sessionRevision: firstPage.revision,
  });
  expect(messageRequests).not.toHaveBeenCalled();
});

it("scrolls the message region to top when clicking the adaptive button in .hub-topbar", async () => {
  window.history.replaceState(null, "", `/app/sessions/${SESSION_ID}`);
  const { container } = render(<App />);
  await flush();

  const topbar = container.querySelector<HTMLElement>(".hub-topbar")!;
  const scroll = container.querySelector<HTMLElement>(".message-scroll")!;
  const scrollTo = vi.fn();
  scroll.scrollTo = scrollTo;

  fireEvent.click(topbar.querySelector("strong")!);
  fireEvent.click(topbar);
  expect(scrollTo).not.toHaveBeenCalled();

  const scrollButton = within(topbar).getByRole("button", { name: "Scroll to top" });
  expect(scrollButton).toHaveAttribute("title", "Scroll to top");
  fireEvent.click(scrollButton);
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "smooth" });
});
