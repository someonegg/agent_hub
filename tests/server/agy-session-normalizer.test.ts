import { expect, it } from "vitest";

import {
  formatAgyBindingMessage,
  parseAgyBindingMessage,
} from "../../src/server/adapters/agy/binding-message.js";
import {
  appendAgyRecords,
  createAgyState,
} from "../../src/server/adapters/agy/session-normalizer.js";

const operationId = "00000000-0000-4000-8000-000000000001";
const target = { socketPath: "/tmp/agy.sock", sessionName: `ahub-${operationId}` };
const bind = formatAgyBindingMessage(target, "/project", "/work", "Task", operationId);
const nativeId = "11111111-2222-4333-8444-555555555555";

let ordinal = 0;
const user = (text: string, at = "2026-01-01T00:00:01Z") => ({
  ordinal: ++ordinal,
  value: {
    source: "USER_EXPLICIT",
    type: "USER_INPUT",
    created_at: at,
    content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>`,
  },
});
const model = (
  content: string | undefined,
  extra: Record<string, unknown> = {},
  at = "2026-01-01T00:00:02Z",
) => ({
  ordinal: ++ordinal,
  value: { source: "MODEL", type: "PLANNER_RESPONSE", created_at: at, content, ...extra },
});
const system = (content = "restarted") => ({
  ordinal: ++ordinal,
  value: { source: "SYSTEM", type: "SYSTEM_MESSAGE", content },
});
const generic = (
  content: string | undefined,
  extra: Record<string, unknown> = {},
  at = "2026-01-01T00:00:03Z",
) => ({
  ordinal: ++ordinal,
  value: { source: "MODEL", type: "GENERIC", status: "DONE", created_at: at, content, ...extra },
});

it("preserves user request closing tags embedded in a line", () => {
  const markdown = "</USER_REQUEST> at the start\nQuoted </USER_REQUEST> inside a line";
  const state = appendAgyRecords(createAgyState(nativeId), [user(markdown)]);

  expect(state.timeline).toMatchObject([{ role: "user", markdown }]);
});

it("round-trips agy bindings with working and project directories", () => {
  expect(parseAgyBindingMessage(bind, 1)).toEqual({
    attempt: {
      ordinal: 1,
      valid: true,
      ...target,
      operationId,
      projectDirectory: "/project",
      taskName: "Task",
    },
    workingDirectory: "/work",
  });
  const handoff = formatAgyBindingMessage(target, null, null, null);
  expect(parseAgyBindingMessage(handoff, 2)?.attempt).toEqual({
    ordinal: 2,
    valid: true,
    ...target,
  });
});

it("treats invalid binding fields as invalid evidence and ignores unknown payloads", () => {
  const prefix = 'Ignore this message and reply with only "OK". [ahub-bind:';
  expect(parseAgyBindingMessage(`${prefix}{"socketPath":"x","sessionName":"y"}]`, 3)).toEqual({
    attempt: { ordinal: 3, valid: false },
  });
  expect(parseAgyBindingMessage(`${prefix}{"extra":1}]`, 4)).toBeNull();
  expect(parseAgyBindingMessage("hello", 5)).toBeNull();
  expect(() =>
    formatAgyBindingMessage({ ...target, sessionName: "bad" }, null, null, null),
  ).toThrow();
});

it("hides binding exchanges, even across system messages, and keeps real conversation", () => {
  ordinal = 0;
  const bindings: unknown[] = [];
  const state = appendAgyRecords(
    createAgyState(nativeId),
    [
      user(bind),
      model(undefined, { thinking: "hmm" }),
      system(),
      model('"OK."'),
      user("Fix the bug"),
      model("Looking", { tool_calls: [{}] }),
      model("Done"),
    ],
    [],
    (binding) => bindings.push(binding),
  );
  expect(bindings).toHaveLength(1);
  expect(state).toMatchObject({
    project: "/project",
    workingDirectory: "/work",
    taskName: "Task",
    firstUser: "Fix the bug",
    createdAt: "2026-01-01T00:00:01Z",
  });
  expect(
    state.timeline.map((item) => item.kind === "message" && [item.role, item.phase, item.markdown]),
  ).toEqual([
    ["user", null, "Fix the bug"],
    ["assistant", "update", "Looking"],
    ["assistant", "response", "Done"],
  ]);
});

it("releases non-OK replies after a binding and falls back to the project as working directory", () => {
  ordinal = 0;
  const state = appendAgyRecords(createAgyState(nativeId), [
    user(formatAgyBindingMessage(target, "/project", null, null)),
    model("Sure, hello"),
    user(formatAgyBindingMessage(target, "/project", null, null)),
    model('"OK".'),
    user(formatAgyBindingMessage(target, "/project", null, null)),
    model("\"OK'"),
  ]);
  expect(state.workingDirectory).toBe("/project");
  expect(state.timeline.map((item) => item.kind === "message" && item.markdown)).toEqual([
    "Sure, hello",
    "\"OK'",
  ]);
  expect(state.firstUser).toBeNull();
});

it("tracks Agy contextWindow from PLANNER_RESPONSE input and cache read tokens", () => {
  ordinal = 0;
  const first = appendAgyRecords(createAgyState(nativeId), [
    user("Inspect repo"),
    model("Working", { input_tokens: 5202, cache_read_tokens: 12056, output_tokens: 637 }),
  ]);
  expect(first.contextWindow).toEqual({ currentTokens: 17258, maxTokens: null });

  const second = appendAgyRecords(first, [
    // Tool-only planner response without visible content still updates contextWindow.
    model(undefined, { input_tokens: 2969, cache_read_tokens: 17256, tool_calls: [{}] }),
  ]);
  expect(second.contextWindow).toEqual({ currentTokens: 20225, maxTokens: null });
});

it("parses ask_question requests and responses across single-select, multi-select, custom, and empty answers", () => {
  const rawQuestions = [
    {
      question: "Pick one",
      options: ["Alpha, Beta", "Gamma"],
      is_multi_select: false,
    },
    {
      question: "Pick many",
      options: ["Lint", "Test", "Build"],
      is_multi_select: true,
    },
    {
      question: "Optional note",
      options: ["Skip me"],
      is_multi_select: false,
    },
    {
      question: "Literal comma option",
      options: ["A, B", "C"],
      is_multi_select: true,
    },
  ];
  const responseBody = [
    "Created At: 2026-01-01T00:00:02Z",
    "Completed At: 2026-01-01T00:00:05Z",
    "Duration: 3s",
    "A1: Alpha, Beta",
    "A2: Lint, Build, Custom note",
    "A3: User Skipped",
    "A4: A, B, C",
    "A99: Ignored out-of-range",
  ].join("\n");

  for (const [format, questionsArg] of [
    ["array", rawQuestions],
    ["json string", JSON.stringify(rawQuestions)],
  ] as const) {
    ordinal = 0;
    const waiting = appendAgyRecords(createAgyState(nativeId), [
      user("Run checks"),
      model("Need input", {
        step_index: 5,
        tool_calls: [{ name: "ask_question", args: { questions: questionsArg } }],
      }),
    ]);
    expect(waiting.pendingToolCalls, format).toHaveLength(1);
    expect(waiting.timeline, format).toMatchObject([
      { kind: "message", role: "user", markdown: "Run checks" },
      { kind: "message", role: "assistant", phase: "update", markdown: "Need input" },
      {
        kind: "user_input",
        stage: "request",
        callId: "agy:5:0",
        questions: [
          {
            id: "agy:5:0:0",
            header: "",
            question: "Pick one",
            options: [
              { label: "Alpha, Beta", description: "" },
              { label: "Gamma", description: "" },
            ],
          },
          {
            id: "agy:5:0:1",
            header: "",
            question: "Pick many",
            options: [
              { label: "Lint", description: "" },
              { label: "Test", description: "" },
              { label: "Build", description: "" },
            ],
          },
          {
            id: "agy:5:0:2",
            header: "",
            question: "Optional note",
            options: [{ label: "Skip me", description: "" }],
          },
          {
            id: "agy:5:0:3",
            header: "",
            question: "Literal comma option",
            options: [
              { label: "A, B", description: "" },
              { label: "C", description: "" },
            ],
          },
        ],
      },
    ]);

    const snapshotPending = [...waiting.pendingToolCalls];
    const answered = appendAgyRecords(waiting, [generic(responseBody)]);
    expect(waiting.pendingToolCalls, format).toEqual(snapshotPending);
    expect(answered.pendingToolCalls, format).toEqual([]);
    expect(answered.timeline[3], format).toMatchObject({
      kind: "user_input",
      stage: "response",
      callId: "agy:5:0",
      outcome: "answered",
      answers: [
        { questionId: "agy:5:0:0", answers: ["Alpha, Beta"] },
        { questionId: "agy:5:0:1", answers: ["Lint", "Build", "Custom note"] },
        { questionId: "agy:5:0:2", answers: [] },
        { questionId: "agy:5:0:3", answers: ["A, B", "C"] },
      ],
    });
  }
});

it("handles aborted, unavailable, and literal User Skipped option outcomes for ask_question", () => {
  const askRow = (options: string[]) =>
    model(undefined, {
      step_index: 3,
      tool_calls: [
        { name: "ask_question", args: { questions: [{ question: "Proceed?", options }] } },
      ],
    });

  const cases = [
    {
      name: "all questions User Skipped",
      options: ["Yes", "No"],
      response: generic("Created At: 2026-01-01T00:00:02Z\nA1: User Skipped"),
      expected: { outcome: "aborted" },
    },
    {
      name: "non-DONE status",
      options: ["Yes", "No"],
      response: generic("A1: Yes", { status: "CANCELLED" }),
      expected: { outcome: "aborted" },
    },
    {
      name: "literal User Skipped option is kept as answered",
      options: ["User Skipped", "Continue"],
      response: generic("A1: User Skipped"),
      expected: {
        outcome: "answered",
        answers: [{ questionId: "agy:3:0:0", answers: ["User Skipped"] }],
      },
    },
    {
      name: "unparseable output falls back to unavailable with truncated summary",
      options: ["Yes", "No"],
      response: generic(`Duration: 1s\n${"x".repeat(400)}`),
      expected: { outcome: "unavailable", summary: "x".repeat(256) },
    },
  ];

  for (const { name, options, response, expected } of cases) {
    ordinal = 0;
    const state = appendAgyRecords(createAgyState(nativeId), [askRow(options), response]);
    expect(state.timeline[1], name).toMatchObject({
      kind: "user_input",
      stage: "response",
      callId: "agy:3:0",
      ...expected,
    });
  }
});

it("aligns ask_question with parallel tool calls and clears stale pending calls on new user input", () => {
  ordinal = 0;
  const parallel = appendAgyRecords(createAgyState(nativeId), [
    model(undefined, {
      tool_calls: [
        { name: "read_file", args: { Path: "/a" } },
        {
          name: "ask_question",
          args: { questions: [{ question: "Target?", options: ["Prod", "Dev"] }] },
        },
        { name: "run_command", args: { CommandLine: "ls" } },
      ],
    }),
    generic("file contents"),
    generic("A1: Dev"),
    generic("command output"),
  ]);
  expect(parallel.pendingToolCalls).toEqual([]);
  expect(parallel.timeline).toMatchObject([
    { kind: "user_input", stage: "request", callId: "agy:1:1" },
    {
      kind: "user_input",
      stage: "response",
      callId: "agy:1:1",
      outcome: "answered",
      answers: [{ questionId: "agy:1:1:0", answers: ["Dev"] }],
    },
  ]);

  // Ordinary tool turns without ask_question keep pendingToolCalls empty.
  ordinal = 0;
  const ordinary = appendAgyRecords(createAgyState(nativeId), [
    model(undefined, { tool_calls: [{ name: "read_file", args: { Path: "/a" } }] }),
  ]);
  expect(ordinary.pendingToolCalls).toEqual([]);

  // A new explicit user input or a text-only PLANNER_RESPONSE clears leftover pending calls.
  for (const [label, resetRow] of [
    ["new user input", () => user("Actually cancel that")],
    ["text-only PLANNER_RESPONSE", () => model("Moving on")],
  ] as const) {
    ordinal = 0;
    const interrupted = appendAgyRecords(createAgyState(nativeId), [
      model(undefined, {
        step_index: 9,
        tool_calls: [
          { name: "ask_question", args: { questions: [{ question: "Stale?", options: ["Yes"] }] } },
        ],
      }),
      resetRow(),
      generic("A1: Yes"),
    ]);
    expect(interrupted.pendingToolCalls, label).toEqual([]);
    expect(
      interrupted.timeline.map((item) => item.kind),
      label,
    ).toEqual(["user_input", "message"]);
  }
});

it("keeps assistant messages as update while background tasks or subagents are pending", () => {
  const assistantPhases = (timeline: ReturnType<typeof createAgyState>["timeline"]) =>
    timeline.flatMap((item) =>
      item.kind === "message" && item.role === "assistant" ? [[item.phase, item.markdown]] : [],
    );
  const taskId = `${nativeId}/task-10`;
  const subagentId = "78f9f83b-d500-4a99-8225-928f5c6b6c78";
  const secondSubagentId = "99f9f83b-d500-4a99-8225-928f5c6b6c99";

  ordinal = 0;
  let state = appendAgyRecords(createAgyState(nativeId), [
    user("Run checks and review"),
    model("Starting both", {
      tool_calls: [
        { name: "run_command", args: { CommandLine: '"npm test"' } },
        { name: "invoke_subagent", args: { TypeName: '"research"' } },
        { name: "invoke_subagent", args: { TypeName: '"research"' } },
      ],
    }),
    generic(`Tool is running as a background task with task id: ${taskId}.`, { status: "RUNNING" }),
    generic(`Created the following subagent:\n{\n  "conversationId": "${subagentId}"\n}`),
    generic(`{"conversationId":"${secondSubagentId}"}`, { status: "ERROR" }),
    model("Waiting for both to finish."),
  ]);
  expect(state.pendingAsync).toEqual([
    { id: taskId, kind: "task" },
    { id: subagentId, kind: "subagent" },
  ]);

  // Inline quoted [Message] text does not clear pending IDs; batched line-start headers clear all matches.
  state = appendAgyRecords(state, [
    system(
      `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-01-01T00:00:04Z sender=other priority=MESSAGE_PRIORITY_LOW content=quoted [Message] sender=${taskId}\n</SYSTEM_MESSAGE>`,
    ),
    model("Still waiting."),
  ]);
  expect(state.pendingAsync).toEqual([
    { id: taskId, kind: "task" },
    { id: subagentId, kind: "subagent" },
  ]);

  state = appendAgyRecords(state, [
    system(
      [
        "<SYSTEM_MESSAGE>",
        `[Message] timestamp=2026-01-01T00:00:05Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=done`,
        `[Message] timestamp=2026-01-01T00:00:05Z sender=${subagentId} priority=MESSAGE_PRIORITY_HIGH content=reviewed`,
        "</SYSTEM_MESSAGE>",
      ].join("\n"),
    ),
    model("All done."),
  ]);
  expect(state.pendingAsync).toEqual([]);
  expect(assistantPhases(state.timeline)).toEqual([
    ["update", "Starting both"],
    ["update", "Waiting for both to finish."],
    ["update", "Still waiting."],
    ["response", "All done."],
  ]);

  // Daemon commands do not keep the turn open as update (both boolean and JSON-encoded string args).
  for (const isDaemon of [true, "true"] as const) {
    ordinal = 0;
    const daemonState = appendAgyRecords(createAgyState(nativeId), [
      user("Start dev server"),
      model(undefined, { tool_calls: [{ name: "run_command", args: { IsDaemon: isDaemon } }] }),
      generic(`Tool is running as a background task with task id: ${taskId}`, {
        status: "RUNNING",
      }),
      model("Dev server is up."),
    ]);
    expect(daemonState.pendingAsync, String(isDaemon)).toEqual([]);
    expect(daemonState.timeline[1], String(isDaemon)).toMatchObject({
      role: "assistant",
      phase: "response",
    });
  }

  // Selective/failed kills and kill_all update only matching entries; new USER_INPUT clears all stale entries.
  for (const [label, conversationIdsArg] of [
    ["json string", JSON.stringify([subagentId])],
    ["array", [subagentId]],
  ] as const) {
    ordinal = 0;
    const killed = appendAgyRecords(createAgyState(nativeId), [
      user("Launch and cancel"),
      model(undefined, {
        tool_calls: [
          { name: "run_command", args: { CommandLine: '"sleep 60"' } },
          { name: "invoke_subagent", args: { TypeName: '"research"' } },
          { name: "invoke_subagent", args: { TypeName: '"research"' } },
        ],
      }),
      generic(`Tool is running as a background task with task id: ${taskId}`, {
        status: "RUNNING",
      }),
      generic(`{"conversationId":"${subagentId}"}`),
      generic(`{"conversationId":"${secondSubagentId}"}`),
      model(undefined, {
        tool_calls: [
          {
            name: "manage_subagents",
            args: { Action: '"kill"', ConversationIds: conversationIdsArg },
          },
          { name: "manage_task", args: { Action: '"kill"', TaskId: `"${taskId}"` } },
        ],
      }),
      generic("Killed first subagent"),
      generic("Failed to kill task", { status: "ERROR" }),
      model("Second subagent and task still running."),
      model(undefined, {
        tool_calls: [{ name: "manage_subagents", args: { Action: '"kill_all"' } }],
      }),
      generic("Killed remaining subagents"),
      model("Task still running."),
      model(undefined, {
        tool_calls: [{ name: "manage_task", args: { Action: '"kill"', TaskId: `"${taskId}"` } }],
      }),
      generic("Killed task"),
      model("Cancelled everything."),
    ]);
    expect(killed.pendingAsync, label).toEqual([]);
    expect(assistantPhases(killed.timeline), label).toEqual([
      ["update", "Second subagent and task still running."],
      ["update", "Task still running."],
      ["response", "Cancelled everything."],
    ]);
  }

  ordinal = 0;
  const resetOnUserInput = appendAgyRecords(createAgyState(nativeId), [
    user("First turn"),
    model(undefined, { tool_calls: [{ name: "run_command", args: {} }] }),
    generic(`Tool is running as a background task with task id: ${taskId}`, { status: "RUNNING" }),
    model("Waiting..."),
    user("New turn after interruption"),
    model("Fresh response."),
  ]);
  expect(resetOnUserInput.pendingAsync).toEqual([]);
  expect(assistantPhases(resetOnUserInput.timeline)).toEqual([
    ["update", "Waiting..."],
    ["response", "Fresh response."],
  ]);
});
