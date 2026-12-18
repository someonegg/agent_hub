import { describe, expect, it } from "vitest";

import { formatClaudeBindingMessage } from "../../src/server/adapters/claude/binding-message.js";
import {
  appendClaudeRecords,
  type ClaudeState,
  createClaudeState,
} from "../../src/server/adapters/claude/session-normalizer.js";

const id = "claude-session";
const target = {
  socketPath: "/tmp/claude.sock",
  sessionName: "ahub-00000000-0000-4000-8000-000000000001",
};
const append = (state: ClaudeState, ...rows: Record<string, unknown>[]) =>
  appendClaudeRecords(
    state,
    rows.map((value, index) => ({ ordinal: state.line + index + 1, value })),
  );
const message = (
  role: "user" | "assistant",
  content: unknown,
  metadata: {
    id?: string;
    stop_reason?: string | null;
    model?: string;
    usage?: Record<string, unknown>;
  } = {},
) => ({
  type: role,
  message: { role, content, ...metadata },
});
const bindingPrompt = message("user", formatClaudeBindingMessage(target, "/bound-project", null));
const timelineContent = (state: ClaudeState) =>
  state.timeline.map((item) =>
    item.kind === "message" ? `${item.role}:${item.markdown}` : item.kind,
  );
const ask = (question: string) =>
  message("assistant", [
    { type: "tool_use", name: "AskUserQuestion", id: "ask", input: { questions: [{ question }] } },
  ]);
const answer = (question: string) =>
  message("user", [
    { type: "tool_result", tool_use_id: "ask", content: { answers: { [question]: "Yes" } } },
  ]);

describe("Claude pasted user text", () => {
  const body = "第一行\n\n    indented line\n";
  const pasted = `<pasted_content id="fea8">\n${body}</pasted_content id="fea8">`;

  it("unwraps a native multiline paste for both the timeline and title fallback", () => {
    const state = append(createClaudeState(id), message("user", `\n\n${pasted}\n`));
    expect(timelineContent(state)).toEqual([`user:${body}`]);
    expect(state.firstUser).toBe(body);
  });

  it("keeps wrappers embedded in surrounding user text intact", () => {
    const embedded = `Before\n${pasted}\nAfter`;
    const state = append(
      createClaudeState(id),
      message("user", [{ type: "text", text: embedded }]),
    );
    expect(timelineContent(state)).toEqual([`user:${embedded}`]);
  });

  it("keeps assistant text and unmatched markers intact", () => {
    const unmatched = pasted.replace('</pasted_content id="fea8">', '</pasted_content id="abcd">');
    const state = append(
      createClaudeState(id),
      message("assistant", pasted),
      message("user", unmatched),
    );
    expect(timelineContent(state)).toEqual([`assistant:${pasted}`, `user:${unmatched}`]);
  });
});

describe("Claude mid-turn queued user attachments", () => {
  const queuedAttachment = (
    attachment: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) => ({
    type: "attachment",
    timestamp: "2026-11-27T00:24:34.144Z",
    attachment: {
      type: "queued_command",
      commandMode: "prompt",
      origin: { kind: "human" },
      humanTurn: true,
      ...attachment,
    },
    ...extra,
  });

  it("emits human mid-turn queued_command prompts as user messages", () => {
    const body = "嗯，改下。\n\n1-3 也调整下， 1没有ffmpeg就跳过";
    const pasted = `<pasted_content id="beef">\n${body}\n</pasted_content id="beef">`;
    const state = append(
      createClaudeState(id),
      message("assistant", "后台审查完成", { stop_reason: "tool_use" }),
      queuedAttachment({ prompt: body }),
      queuedAttachment({ prompt: [{ type: "text", text: pasted }] }),
      message("assistant", "收到，开工。", { stop_reason: "tool_use" }),
    );
    expect(timelineContent(state)).toEqual([
      "assistant:后台审查完成",
      `user:${body}`,
      `user:${body}\n`,
      "assistant:收到，开工。",
    ]);
    expect(state.timeline[1]).toMatchObject({
      kind: "message",
      role: "user",
      phase: null,
      timestamp: "2026-11-27T00:24:34.144Z",
    });
    expect(state.firstUser).toBe(body);
  });

  it("ignores non-human, non-prompt, sidechain, and system attachments", () => {
    const before = append(createClaudeState(id), message("user", "Hello"));
    for (const row of [
      { type: "attachment", attachment: { type: "prompt_snapshot", prompt: "ignored" } },
      queuedAttachment({ prompt: "non-human turn", humanTurn: false }),
      queuedAttachment({ prompt: "system origin", origin: { kind: "system" } }),
      queuedAttachment({ prompt: "task mode", commandMode: "task-notification" }),
      queuedAttachment({ prompt: "<task-notification>done</task-notification>" }),
      queuedAttachment({ prompt: "sidechain" }, { isSidechain: true }),
      queuedAttachment({ prompt: "subagent" }, { parent_tool_use_id: "tool_1" }),
      queuedAttachment({ prompt: "meta" }, { isMeta: true }),
    ]) {
      const after = append(before, row);
      expect(after.timeline, JSON.stringify(row)).toBe(before.timeline);
    }
  });

  it("treats mid-turn queued user prompts as real turns for binding suppression", () => {
    const cleared = append(
      createClaudeState(id),
      bindingPrompt,
      queuedAttachment({ prompt: "Follow-up prompt" }),
      message("assistant", "OK"),
    );
    expect(timelineContent(cleared)).toEqual(["user:Follow-up prompt", "assistant:OK"]);

    const bound = append(
      createClaudeState(id),
      queuedAttachment({ prompt: formatClaudeBindingMessage(target, "/queued-project", "Queued") }),
      message("assistant", "OK"),
    );
    expect(bound.timeline).toEqual([]);
    expect(bound).toMatchObject({
      project: "/queued-project",
      taskName: "Queued",
      firstUser: null,
    });
  });
});

describe("Claude incremental allocation", () => {
  it("reuses timeline and question collections for records without display items", () => {
    const before = append(createClaudeState(id), message("user", "Hello"), ask("Continue?"));
    for (const row of [
      { type: "progress", cwd: "/ignored" },
      message("user", "<system-reminder>hidden</system-reminder>"),
      message("user", "<system-context>hidden</system-context>"),
      message("user", "<ide_opened_file>hidden</ide_opened_file>"),
      message("user", "<ide_selection>hidden</ide_selection>"),
      message("assistant", [{ type: "tool_use", name: "Read", id: "read", input: {} }]),
      message("user", [{ type: "tool_result", tool_use_id: "missing", content: "result" }]),
    ]) {
      const after = append(before, row);
      expect(after.timeline, JSON.stringify(row)).toBe(before.timeline);
      expect(after.questions, JSON.stringify(row)).toBe(before.questions);
    }
  });

  it("updates metadata and identity diagnostics while reusing collections", () => {
    const before = createClaudeState(id);
    const after = append(
      before,
      { type: "system", cwd: "/project", version: "1", timestamp: "2026-01-01T00:00:00Z" },
      { type: "custom-title", customTitle: "Title" },
      { type: "ai-title", aiTitle: "AI title" },
      { type: "system", sessionId: "conflicting" },
    );
    expect(after.timeline).toBe(before.timeline);
    expect(after.questions).toBe(before.questions);
    expect(after).toMatchObject({
      cwd: "/project",
      firstCwd: "/project",
      version: "1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      customTitle: "Title",
      identityConflict: true,
    });
    expect(after.diagnostics).toHaveLength(1);
    expect(before.cwd).toBeNull();
  });

  it("hides binding messages and extracts project/task metadata synchronously", () => {
    const before = createClaudeState(id);
    const after = append(
      before,
      message("user", formatClaudeBindingMessage(target, "/bound-project", "Bound task")),
    );
    expect(after.timeline).toBe(before.timeline);
    expect(after.questions).toBe(before.questions);
    expect(after).toMatchObject({
      project: "/bound-project",
      taskName: "Bound task",
      firstUser: null,
    });
  });

  it("hides immediate OK binding replies across thinking rows and incremental splits", () => {
    for (const ack of [
      "OK",
      "OK.",
      "OK!",
      "ok",
      '"OK"',
      '"OK."',
      '"OK".',
      "'OK'",
      "`OK`",
      "\n  OK  \n",
    ]) {
      const before = createClaudeState(id);
      const after = append(
        before,
        bindingPrompt,
        message("assistant", [{ type: "text", text: ack }]),
      );
      expect(after.timeline, ack).toBe(before.timeline);
      expect(after.questions, ack).toBe(before.questions);
      expect(after.pendingBindingReply, ack).toBeNull();
    }

    const rows: Record<string, unknown>[] = [
      bindingPrompt,
      { type: "progress", cwd: "/ignored" },
      { type: "system", subtype: "api_error" },
      { type: "ai-title", aiTitle: "Bound" },
      { type: "user", isMeta: true, message: { role: "user", content: "meta" } },
      message("user", "<system-reminder>hook context</system-reminder>"),
      {
        type: "assistant",
        isSidechain: true,
        message: { role: "assistant", content: "Sidechain noise" },
      },
      message("assistant", [{ type: "thinking", thinking: "Just reply OK." }], {
        id: "msg_bind_1",
        stop_reason: "end_turn",
      }),
      message("assistant", [{ type: "redacted_thinking", data: "opaque" }], {
        id: "msg_other_thinking",
        stop_reason: "end_turn",
      }),
      message("assistant", [{ type: "text", text: "OK" }], {
        id: "msg_bind_1",
        stop_reason: "end_turn",
      }),
      // A second OK without another binding message is kept.
      message("assistant", "OK"),
      bindingPrompt,
      message(
        "assistant",
        [
          { type: "thinking", thinking: "Short ack" },
          { type: "text", text: "OK." },
        ],
        { id: "msg_bind_2", stop_reason: "end_turn" },
      ),
      message("user", "Real prompt"),
      message("assistant", "OK"),
    ];
    const full = append(createClaudeState(id), ...rows);
    expect(timelineContent(full)).toEqual(["assistant:OK", "user:Real prompt", "assistant:OK"]);
    for (let split = 0; split <= rows.length; split++) {
      const partial = append(createClaudeState(id), ...rows.slice(0, split));
      const beforeTimeline = [...partial.timeline];
      const merged = append(partial, ...rows.slice(split));
      expect(merged).toEqual(full);
      expect(partial.timeline).toEqual(beforeTimeline);
    }
  });

  const okBlock = [{ type: "text", text: "OK" }];
  it("retains visible replies after a binding", () => {
    const cases: { name: string; rows: Record<string, unknown>[]; expected?: string[] }[] = [
      {
        name: "substantial assistant reply",
        rows: [
          message("assistant", "Native Claude integration response"),
          message("assistant", "OK"),
        ],
        expected: ["assistant:Native Claude integration response", "assistant:OK"],
      },
      {
        name: "API error marked with isApiErrorMessage",
        rows: [{ ...message("assistant", okBlock), isApiErrorMessage: true }],
      },
      {
        name: "synthetic model error",
        rows: [message("assistant", okBlock, { model: "<synthetic>" })],
      },
      {
        name: "assistant row with tool_use block",
        rows: [
          message("assistant", [
            ...okBlock,
            { type: "tool_use", id: "t1", name: "Read", input: {} },
          ]),
        ],
      },
      {
        name: "assistant row with tool_use stop_reason",
        rows: [message("assistant", okBlock, { stop_reason: "tool_use" })],
      },
      ...["msg_b", undefined].map((msgId) => ({
        name: `${msgId === undefined ? "missing" : "different"} assistant message ID after thinking row`,
        rows: [
          message("assistant", [{ type: "thinking", thinking: "hmm" }], {
            id: "msg_a",
            stop_reason: null,
          }),
          message("assistant", okBlock, { id: msgId, stop_reason: "end_turn" }),
        ],
      })),
      {
        name: "user interruption clears pending binding reply",
        rows: [message("user", "[Request interrupted by user]"), message("assistant", "OK")],
      },
      {
        name: "local command clears pending binding reply",
        rows: [message("user", "<command-name>/help</command-name>"), message("assistant", "OK")],
      },
    ];
    for (const { name, rows, expected = ["assistant:OK"] } of cases) {
      const state = append(createClaudeState(id), bindingPrompt, ...rows);
      expect(timelineContent(state), name).toEqual(expected);
    }
  });

  it("copies the timeline only when emitting and preserves existing items", () => {
    const before = append(createClaudeState(id), message("user", "Hello"));
    const after = append(before, message("assistant", "World"));
    expect(after.timeline).not.toBe(before.timeline);
    expect(after.timeline[0]).toBe(before.timeline[0]);
    expect(before.timeline).toHaveLength(1);
    expect(after.timeline[1]).toMatchObject({ id: `${id}:2`, ordinal: 2, markdown: "World" });
    expect(after.questions).toBe(before.questions);
  });

  it("copies questions on insertion and consumption without changing old snapshots", () => {
    const empty = createClaudeState(id);
    const requested = append(empty, ask("Continue?"));
    const originalQuestions = requested.questions.get("ask");
    expect(requested.questions).not.toBe(empty.questions);
    expect(empty.questions.size).toBe(0);
    const answered = append(requested, answer("Continue?"));
    expect(answered.questions).not.toBe(requested.questions);
    expect(answered.questions.size).toBe(0);
    expect(requested.questions.get("ask")).toBe(originalQuestions);
    expect(answered.timeline[1]).toMatchObject({ outcome: "answered" });
  });

  it("uses the latest duplicate call ID and consumes questions within the same batch", () => {
    const before = append(createClaudeState(id), ask("Old?"));
    const rows = [ask("First?"), ask("Latest?"), answer("Latest?"), answer("Latest?")];
    const full = append(before, ...rows);
    expect(full.questions.size).toBe(0);
    expect(before.questions.get("ask")?.[0]?.question).toBe("Old?");
    expect(full.timeline).toHaveLength(4);
    expect(full.timeline[3]).toMatchObject({
      outcome: "answered",
      answers: [{ questionId: "ask:0", answers: ["Yes"] }],
    });
    expect(full.timeline.map(({ id: itemId, ordinal }) => [itemId, ordinal])).toEqual(
      full.timeline.map((_, index) => [`${id}:${index + 1}`, index + 1]),
    );
    for (let split = 0; split <= rows.length; split++) {
      const partial = append(before, ...rows.slice(0, split));
      const snapshot = [...partial.questions];
      expect(append(partial, ...rows.slice(split))).toEqual(full);
      expect([...partial.questions]).toEqual(snapshot);
    }
  });

  it("tracks main-chain contextWindow from assistant usage while ignoring sidechains and empty usage", () => {
    const first = append(
      createClaudeState(id),
      message("assistant", [{ type: "text", text: "Hello" }], {
        usage: {
          input_tokens: 1200,
          cache_creation_input_tokens: 3000,
          cache_read_input_tokens: 8000,
          output_tokens: 50,
        },
      }),
      {
        type: "assistant",
        isSidechain: true,
        message: {
          role: "assistant",
          content: "Sidechain",
          usage: { input_tokens: 999999 },
        },
      },
      message("assistant", [{ type: "text", text: "No input usage" }], {
        usage: { output_tokens: 25 },
      }),
    );
    expect(first.contextWindow).toEqual({ currentTokens: 12200, maxTokens: null });

    const second = append(
      first,
      message("assistant", [{ type: "tool_use", id: "t1", name: "Read", input: {} }], {
        usage: { input_tokens: 400, cache_read_input_tokens: 15000 },
      }),
    );
    expect(second.contextWindow).toEqual({ currentTokens: 15400, maxTokens: null });
  });

  it("splits comma-joined multiSelect answers while preserving single-select, literal commas, and snapshot immutability", () => {
    const requested = append(
      createClaudeState(id),
      message("assistant", [
        {
          type: "tool_use",
          name: "AskUserQuestion",
          id: "multi-ask",
          input: {
            questions: [
              {
                question: "Checks?",
                multiSelect: true,
                options: [{ label: "Lint" }, { label: "Test" }, { label: "Build" }],
              },
              {
                question: "Single with comma?",
                multiSelect: false,
                options: [{ label: "Alpha, Beta" }, { label: "Gamma" }],
              },
              {
                question: "Multi with literal comma option?",
                multiSelect: true,
                options: [{ label: "One, Two" }, { label: "Three" }],
              },
              {
                question: "Array form?",
                multiSelect: true,
                options: [{ label: "X" }, { label: "Y" }],
              },
            ],
          },
        },
      ]),
    );
    const originalMultiSelect = requested.questionMultiSelect.get("multi-ask");
    expect(originalMultiSelect).toEqual([true, false, true, true]);

    const answered = append(
      requested,
      message("user", [
        {
          type: "tool_result",
          tool_use_id: "multi-ask",
          content: {
            answers: {
              "Checks?": "Lint, Build",
              "Single with comma?": "Alpha, Beta",
              "Multi with literal comma option?": "One, Two, Three",
              "Array form?": ["X", "Y"],
            },
          },
        },
      ]),
    );
    expect(requested.questionMultiSelect.get("multi-ask")).toBe(originalMultiSelect);
    expect(answered.questionMultiSelect.size).toBe(0);
    expect(answered.timeline[1]).toMatchObject({
      kind: "user_input",
      stage: "response",
      callId: "multi-ask",
      outcome: "answered",
      answers: [
        { questionId: "multi-ask:0", answers: ["Lint", "Build"] },
        { questionId: "multi-ask:1", answers: ["Alpha, Beta"] },
        { questionId: "multi-ask:2", answers: ["One, Two", "Three"] },
        { questionId: "multi-ask:3", answers: ["X", "Y"] },
      ],
    });

    // Overwriting a duplicate callId from multiSelect to single-select clears stale multiSelect state.
    const overridden = append(
      requested,
      message("assistant", [
        {
          type: "tool_use",
          name: "AskUserQuestion",
          id: "multi-ask",
          input: {
            questions: [
              {
                question: "Now single?",
                multiSelect: false,
                options: [{ label: "A" }, { label: "B" }],
              },
            ],
          },
        },
      ]),
      message("user", [
        {
          type: "tool_result",
          tool_use_id: "multi-ask",
          content: { answers: { "Now single?": "A, B" } },
        },
      ]),
    );
    expect(requested.questionMultiSelect.get("multi-ask")).toBe(originalMultiSelect);
    expect(overridden.questionMultiSelect.size).toBe(0);
    expect(overridden.timeline[2]).toMatchObject({
      kind: "user_input",
      stage: "response",
      callId: "multi-ask",
      outcome: "answered",
      answers: [{ questionId: "multi-ask:0", answers: ["A, B"] }],
    });
  });
});
