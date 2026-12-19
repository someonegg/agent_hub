import type { SessionContextWindow, TimelineItem } from "../../../shared/domain.js";
import type { DomainDiagnostic } from "../../domain/session-domain.js";
import { truncateText } from "../../domain/session-text.js";
import { type DecodedRecord, isObject } from "../shared/jsonl-decoder.js";
import { MAX_MESSAGE_CHARS, MAX_SESSION_DIAGNOSTICS } from "../shared/limits.js";
import {
  isAgyUserInput,
  parseAgyBindingRecord,
  type ParsedAgyBindingRecord,
} from "./interaction.js";
import { extractAgyUserRequest } from "./user-content.js";
import {
  normalizeAgyQuestionResponse,
  parseAgyAskQuestion,
  type PendingAgyQuestion,
} from "./user-input-normalizer.js";

export interface PendingAgyAsync {
  readonly id: string;
  readonly kind: "task" | "subagent";
}

export type PendingAgyToolCall =
  | { readonly kind: "ask_question"; readonly question: PendingAgyQuestion }
  | { readonly kind: "run_command" }
  | { readonly kind: "invoke_subagent" }
  | { readonly kind: "manage_task"; readonly taskId: string }
  | { readonly kind: "manage_subagents"; readonly ids: readonly string[] | "all" };

export interface AgyState {
  readonly nativeId: string;
  readonly line: number;
  readonly timeline: readonly TimelineItem[];
  readonly diagnostics: readonly DomainDiagnostic[];
  readonly decoderDiagnostics: readonly DomainDiagnostic[];
  readonly project: string | null;
  readonly workingDirectory: string | null;
  readonly taskName: string | null;
  readonly firstUser: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly pendingBindingReply: boolean;
  readonly pendingToolCalls: readonly (PendingAgyToolCall | null)[];
  readonly pendingAsync: readonly PendingAgyAsync[];
  readonly contextWindow: SessionContextWindow | null;
}

/** Decoder codes are renamed to adapter-neutral session diagnostics. */
export function agyDecoderDiagnostics(
  diagnostics: readonly DomainDiagnostic[],
): DomainDiagnostic[] {
  return diagnostics.map((d) =>
    d.code === "malformed_json" ? { ...d, code: "invalid_jsonl" } : d,
  );
}

export function createAgyState(nativeId: string): AgyState {
  return {
    nativeId,
    line: 0,
    timeline: [],
    diagnostics: [],
    decoderDiagnostics: [],
    project: null,
    workingDirectory: null,
    taskName: null,
    firstUser: null,
    createdAt: null,
    updatedAt: null,
    pendingBindingReply: false,
    pendingToolCalls: [],
    pendingAsync: [],
    contextWindow: null,
  };
}

const BINDING_REPLY = /^ok[.!]?$/i;

function isBindingReply(content: string): boolean {
  let text = content.trim();
  const unpunctuated = text.replace(/[.!]$/, "").trim();
  const quote = unpunctuated.charAt(0);
  if (unpunctuated.length >= 2 && ['"', "'", "`"].includes(quote) && unpunctuated.endsWith(quote)) {
    text = unpunctuated.slice(1, -1).trim();
  }
  return BINDING_REPLY.test(text);
}

export function appendAgyRecords(
  previous: AgyState,
  records: readonly DecodedRecord[],
  diagnostics: readonly DomainDiagnostic[] = [],
  onBinding?: (binding: ParsedAgyBindingRecord) => void,
): AgyState {
  if (
    records.length === 0 &&
    JSON.stringify(previous.decoderDiagnostics) === JSON.stringify(diagnostics)
  )
    return previous;
  const state = { ...previous };
  const newItems: TimelineItem[] = [];
  let pendingToolCalls = previous.pendingToolCalls;
  let pendingAsync = previous.pendingAsync;
  type NewItem<T = TimelineItem> = T extends TimelineItem ? Omit<T, "id" | "ordinal"> : never;
  const emit = (item: NewItem) => {
    const ordinal = previous.timeline.length + newItems.length + 1;
    if (item.kind === "message") {
      item = { ...item, markdown: truncateText(item.markdown, MAX_MESSAGE_CHARS).text };
    }
    newItems.push({ ...item, id: `${state.nativeId}:${ordinal}`, ordinal } as TimelineItem);
  };

  for (const record of records) {
    const { ordinal, value: row } = record;
    state.line = ordinal;
    const timestamp =
      typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at))
        ? row.created_at
        : null;
    if (timestamp) {
      state.createdAt ??= timestamp;
      state.updatedAt = timestamp;
    }
    if (isAgyUserInput(row)) {
      if (pendingToolCalls.length > 0) pendingToolCalls = [];
      if (pendingAsync.length > 0) pendingAsync = [];
      const binding = parseAgyBindingRecord(record);
      if (binding) {
        const { attempt } = binding.event;
        if (attempt.valid) {
          state.project = attempt.projectDirectory ?? state.project;
          state.workingDirectory =
            binding.workingDirectory ?? attempt.projectDirectory ?? state.workingDirectory;
          state.taskName = attempt.taskName ?? state.taskName;
        }
        state.pendingBindingReply = true;
        onBinding?.(binding.event);
        continue;
      }
      state.pendingBindingReply = false;
      const markdown = extractAgyUserRequest(typeof row.content === "string" ? row.content : "");
      if (!markdown.trim()) continue;
      state.firstUser ??= markdown;
      emit({ kind: "message", role: "user", phase: null, itemType: null, markdown, timestamp });
      continue;
    }
    if (row.source === "SYSTEM" && row.type === "SYSTEM_MESSAGE") {
      if (pendingAsync.length > 0 && typeof row.content === "string") {
        const senders = extractSystemMessageSenders(row.content);
        if (senders.size > 0) {
          pendingAsync = pendingAsync.filter((entry) => !senders.has(entry.id));
        }
      }
      continue;
    }
    if (row.source === "MODEL" && row.type === "GENERIC") {
      if (pendingToolCalls.length > 0) {
        const [pending, ...rest] = pendingToolCalls;
        pendingToolCalls = rest;
        if (pending?.kind === "ask_question") {
          emit(normalizeAgyQuestionResponse(pending.question, row, timestamp));
        } else if (pending) {
          pendingAsync = applyPendingToolResult(pendingAsync, pending, row);
        }
      }
      continue;
    }
    if (row.source !== "MODEL" || row.type !== "PLANNER_RESPONSE") continue;
    const contextWindow = parseAgyContextWindow(row);
    if (contextWindow) state.contextWindow = contextWindow;
    const content = typeof row.content === "string" ? row.content : "";
    const toolCalls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
    const hasToolCalls = toolCalls.length > 0;
    if (state.pendingBindingReply) {
      if (!hasToolCalls && !content.trim()) continue;
      state.pendingBindingReply = false;
      if (!hasToolCalls && isBindingReply(content)) continue;
    }
    if (content.trim()) {
      emit({
        kind: "message",
        role: "assistant",
        phase: hasToolCalls || pendingAsync.length > 0 ? "update" : "response",
        itemType: null,
        markdown: content,
        timestamp,
      });
    }
    if (hasToolCalls) {
      const stepIndex =
        typeof row.step_index === "number" && Number.isInteger(row.step_index)
          ? row.step_index
          : null;
      const queue: (PendingAgyToolCall | null)[] = [];
      for (const [toolIndex, call] of toolCalls.entries()) {
        if (!isObject(call)) {
          queue.push(null);
          continue;
        }
        if (call.name === "ask_question") {
          const callId = `agy:${stepIndex ?? ordinal}:${toolIndex}`;
          const pending = parseAgyAskQuestion(callId, call.args);
          if (pending) {
            emit({
              kind: "user_input",
              stage: "request",
              callId: pending.callId,
              questions: pending.questions,
              timestamp,
            });
            queue.push({ kind: "ask_question", question: pending });
            continue;
          }
        }
        queue.push(parseAsyncToolCall(call));
      }
      pendingToolCalls = queue.some(Boolean) ? queue : [];
    } else if (pendingToolCalls.length > 0) {
      pendingToolCalls = [];
    }
  }
  return {
    ...state,
    timeline: newItems.length ? [...previous.timeline, ...newItems] : previous.timeline,
    pendingToolCalls,
    pendingAsync,
    decoderDiagnostics: diagnostics,
    diagnostics: diagnostics.slice(0, MAX_SESSION_DIAGNOSTICS),
  };
}

const TASK_ID_PATTERN = /task id:\s*(\S+?)[.,;:'")\]}]*(?=\s|$)/i;
const SUBAGENT_ID_PATTERN = /"conversationId"\s*:\s*"([^"]+)"/;
const SYSTEM_SENDER_PATTERN = /^\[Message\][^\n]*?\bsender=(\S+)/gm;

function parseToolArg(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseAsyncToolCall(call: Record<string, unknown>): PendingAgyToolCall | null {
  const args = isObject(call.args) ? call.args : null;
  if (call.name === "run_command") {
    return parseToolArg(args?.IsDaemon) === true ? null : { kind: "run_command" };
  }
  if (call.name === "invoke_subagent") {
    return { kind: "invoke_subagent" };
  }
  if (call.name === "manage_task" && parseToolArg(args?.Action) === "kill") {
    const taskId = parseToolArg(args?.TaskId);
    return typeof taskId === "string" && taskId ? { kind: "manage_task", taskId } : null;
  }
  if (call.name === "manage_subagents") {
    const action = parseToolArg(args?.Action);
    if (action === "kill_all") return { kind: "manage_subagents", ids: "all" };
    if (action === "kill") {
      const rawIds = parseToolArg(args?.ConversationIds);
      const ids = Array.isArray(rawIds)
        ? rawIds.filter((id): id is string => typeof id === "string" && id.length > 0)
        : [];
      return ids.length > 0 ? { kind: "manage_subagents", ids } : null;
    }
  }
  return null;
}

function addPendingAsync(
  current: readonly PendingAgyAsync[],
  entry: PendingAgyAsync,
): readonly PendingAgyAsync[] {
  return current.some((item) => item.id === entry.id) ? current : [...current, entry];
}

function applyPendingToolResult(
  current: readonly PendingAgyAsync[],
  pending: Exclude<PendingAgyToolCall, { kind: "ask_question" }>,
  row: Record<string, unknown>,
): readonly PendingAgyAsync[] {
  const content = typeof row.content === "string" ? row.content : "";
  if (pending.kind === "run_command") {
    if (row.status !== "RUNNING") return current;
    const taskId = TASK_ID_PATTERN.exec(content)?.[1];
    return taskId ? addPendingAsync(current, { id: taskId, kind: "task" }) : current;
  }
  if (pending.kind === "invoke_subagent") {
    if (row.status !== "DONE") return current;
    const id = SUBAGENT_ID_PATTERN.exec(content)?.[1];
    return id ? addPendingAsync(current, { id, kind: "subagent" }) : current;
  }
  if (row.status !== "DONE" || current.length === 0) return current;
  if (pending.kind === "manage_task") {
    return current.filter((item) => item.id !== pending.taskId);
  }
  if (pending.ids === "all") {
    return current.filter((item) => item.kind !== "subagent");
  }
  const removed = new Set(pending.ids);
  return current.filter((item) => !removed.has(item.id));
}

function extractSystemMessageSenders(content: string): Set<string> {
  const senders = new Set<string>();
  for (const match of content.matchAll(SYSTEM_SENDER_PATTERN)) {
    const sender = match[1];
    if (sender) senders.add(sender);
  }
  return senders;
}

function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

function parseAgyContextWindow(row: Record<string, unknown>): SessionContextWindow | null {
  const currentTokens = tokenCount(row.input_tokens) + tokenCount(row.cache_read_tokens);
  return currentTokens > 0 ? { currentTokens, maxTokens: null } : null;
}
