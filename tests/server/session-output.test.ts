import { expect, it } from "vitest";

import {
  formatResult,
  mapInspect,
  mapList,
  mapTerminal,
} from "../../src/server/cli/session-output.js";
import type {
  SessionListResponse,
  SessionMessagesResponse,
} from "../../src/shared/api-contract.js";

const base = {
  session: {
    id: "child",
    title: "修复\n登录\t问题",
    status: "live",
    origin: {
      sourceType: "codex",
      runtimeName: "Codex",
      agent: "work",
      runtimeVersion: "secret",
    },
    workingDirectory: "/project/worktree",
    projectDirectory: "/project",
    createdAt: null,
    updatedAt: null,
    resume: { allowed: true, reason: null, secret: "secret" },
    sourceId: "native/child",
  },
  total: 44,
  interaction: {
    supported: true,
    tmux: null,
    state: "connected",
    activity: "working",
    supersededBySessionId: null,
    attachCommand: "secret",
  },
  items: [],
  secret: "secret",
} as unknown as SessionMessagesResponse;
const record = { id: "record", ordinal: 42, timestamp: null, secret: "secret" };

it("maps the list with a field whitelist", () => {
  const response = {
    agents: [{ nickname: "default", runtimeName: "Codex" }],
    projects: [{ directory: "/project" }],
    revision: "secret",
    sessions: [
      {
        id: "main",
        sourceId: "native/main",
        title: "title",
        status: "normal",
        agent: "default",
        projectDirectory: "/project",
        updatedAt: null,
        secret: "secret",
      },
      {
        id: "missing",
        title: "missing",
        status: "archived",
        agent: "work",
        projectDirectory: null,
        updatedAt: null,
      },
    ],
  } as unknown as SessionListResponse;
  const list = mapList(response, undefined, true);
  expect(list).toEqual({
    sessions: [
      {
        id: "main",
        nativeSessionId: "native/main",
        title: "title",
        status: "normal",
        agent: "default",
        projectDirectory: "/project",
        updatedAt: null,
      },
      {
        id: "missing",
        nativeSessionId: null,
        title: "missing",
        status: "archived",
        agent: "work",
        projectDirectory: null,
        updatedAt: null,
      },
    ],
  });
  expect(mapList({ agents: [], projects: [], sessions: [], revision: "" }, "/project")).toEqual({
    sessions: [],
  });
});

it("renders unsupported, empty pages, cancelled and unavailable outcomes", () => {
  const mapped = mapInspect({
    ...base,
    interaction: { supported: false, attachCommand: "secret" },
    total: 0,
  });
  expect(mapped.session.nativeSessionId).toBe("native/child");
  expect("contextWindow" in mapped.session).toBe(false);
  expect(mapped.interaction).toEqual({ supported: false, tmux: null });
  const withContext = mapInspect({
    ...base,
    session: {
      ...base.session,
      contextWindow: { currentTokens: 28500, maxTokens: 258400, secret: "secret" },
    },
  } as unknown as SessionMessagesResponse);
  expect(withContext.session.contextWindow).toEqual({ currentTokens: 28500, maxTokens: 258400 });
  expect(formatResult("inspect", mapped)).toContain("Interaction: unsupported");
  expect(formatResult("inspect", mapped)).toContain("No visible items.\n\nTotal: 0");
  const outcomes = mapInspect({
    ...base,
    items: [
      { ...record, kind: "user_input", stage: "response", callId: "call", outcome: "aborted" },
      {
        ...record,
        kind: "user_input",
        stage: "response",
        callId: "call",
        outcome: "unavailable",
        summary: "读取失败\n详细说明",
      },
    ],
  } as unknown as SessionMessagesResponse);
  expect(formatResult("inspect", outcomes)).toContain("Answer ---\nCancelled.");
  expect(formatResult("inspect", outcomes)).toContain(
    "Answer ---\nUnavailable: 读取失败\n详细说明",
  );
});
it("maps terminal fields explicitly", () => {
  expect(
    mapTerminal({
      content: "screen",
      truncated: false,
      capturedAt: "now",
      secret: "secret",
    } as Parameters<typeof mapTerminal>[0]),
  ).toEqual({ content: "screen", truncated: false, capturedAt: "now" });
});

it("adds hints only to assistant response Plans", () => {
  for (const [role, phase, itemType, hinted] of [
    ["assistant", "response", "plan", true],
    ["assistant", "update", "plan", false],
  ] as const) {
    const mapped = mapInspect({
      ...base,
      items: [
        {
          ...record,
          kind: "message",
          role,
          phase,
          itemType,
          markdown: "完整计划\n1. 实施\n2. 验证",
        },
      ],
    });
    const item = mapped.items[0]!;
    expect("inputHint" in item, `${role} ${phase}`).toBe(hinted);
    const text = formatResult("inspect", mapped);
    expect(text, `${role} ${phase}`).toContain("完整计划\n1. 实施\n2. 验证");
    expect(text.includes("session terminal child"), `${role} ${phase}`).toBe(hinted);
    expect(mapped.total, `${role} ${phase}`).toBe(44);
  }
});

it("aligns complete session list columns, including empty projects and long opaque IDs", () => {
  const row = {
    id: "id",
    nativeSessionId: "native/list-id",
    title: "中文 title",
    status: "live",
    agent: "工作",
    projectDirectory: "/project",
    updatedAt: null,
  };
  expect(
    formatResult("list", {
      sessions: [
        row,
        {
          ...row,
          id: "opaque-session-with-a-long-native-id",
          status: "archived",
          agent: "e\u0301",
          projectDirectory: null,
          title: "👩🏽‍💻 fix",
        },
      ],
    }),
  ).toBe(
    [
      "ID                                    STATUS    AGENT  PROJECT   TITLE",
      "id                                    live      工作   /project  中文 title",
      "opaque-session-with-a-long-native-id  archived  e\u0301                👩🏽‍💻 fix",
    ].join("\n"),
  );
  const withTask = formatResult("list", {
    sessions: [row, { ...row, taskName: "修复" }],
  }).split("\n");
  expect(withTask).toEqual([
    "ID  STATUS  AGENT  PROJECT   TASK  TITLE",
    "id  live    工作   /project        中文 title",
    "id  live    工作   /project  修复  中文 title",
  ]);
  expect(formatResult("list", { sessions: [] })).toBe(
    "ID  STATUS  AGENT  PROJECT  TITLE\nNo sessions.",
  );
});
