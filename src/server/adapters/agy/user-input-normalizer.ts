import type { TimelineItem, UserInputAnswer, UserInputQuestion } from "../../../shared/domain.js";
import { MAX_PREVIEW_CHARS, truncateText } from "../../domain/session-text.js";
import { isObject } from "../shared/jsonl-decoder.js";
import { splitMultiSelectAnswer } from "../shared/user-input-answers.js";

export interface PendingAgyQuestion {
  readonly callId: string;
  readonly questions: readonly UserInputQuestion[];
  readonly multiSelect: readonly boolean[];
}

type NewResponse<T = Extract<TimelineItem, { kind: "user_input"; stage: "response" }>> =
  T extends TimelineItem ? Omit<T, "id" | "ordinal"> : never;

const HEADER_LINE = /^(?:Created At|Completed At|Duration):/;
const ANSWER_LINE = /^A(\d+):[ \t]?(.*)$/;
const USER_SKIPPED = "User Skipped";

export function parseAgyAskQuestion(callId: string, args: unknown): PendingAgyQuestion | null {
  if (!isObject(args)) return null;
  let rawQuestions: unknown = args.questions;
  if (typeof rawQuestions === "string") {
    try {
      rawQuestions = JSON.parse(rawQuestions);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(rawQuestions)) return null;

  const questions: UserInputQuestion[] = [];
  const multiSelect: boolean[] = [];
  for (const [index, value] of rawQuestions.entries()) {
    if (!isObject(value) || typeof value.question !== "string") continue;
    const options = Array.isArray(value.options)
      ? value.options
          .filter((option): option is string => typeof option === "string")
          .map((label) => ({ label, description: "" }))
      : [];
    questions.push({
      id: `${callId}:${index}`,
      header: "",
      question: value.question,
      options,
    });
    multiSelect.push(value.is_multi_select === true);
  }
  if (questions.length === 0) return null;
  return { callId, questions, multiSelect };
}

export function normalizeAgyQuestionResponse(
  pending: PendingAgyQuestion,
  row: Record<string, unknown>,
  timestamp: string | null,
): NewResponse {
  const base = {
    kind: "user_input",
    stage: "response",
    callId: pending.callId,
    timestamp,
  } as const;

  if (row.status !== "DONE") {
    return { ...base, outcome: "aborted" };
  }

  const content = typeof row.content === "string" ? row.content : "";
  const lines = content.split(/\r?\n/);
  const matched = new Map<number, string>();
  const nonHeaderLines: string[] = [];

  for (const line of lines) {
    if (HEADER_LINE.test(line)) continue;
    nonHeaderLines.push(line);
    const match = ANSWER_LINE.exec(line);
    if (!match) continue;
    const num = Number(match[1]);
    if (!Number.isInteger(num) || num < 1 || num > pending.questions.length) continue;
    matched.set(num - 1, match[2] ?? "");
  }

  if (matched.size === 0) {
    const fallback =
      nonHeaderLines.join("\n").trim() || content.trim() || "User input response was unavailable.";
    return {
      ...base,
      outcome: "unavailable",
      summary: truncateText(fallback, MAX_PREVIEW_CHARS).text,
    };
  }

  let allSkipped = true;
  const answers: UserInputAnswer[] = pending.questions.map((question, index) => {
    const raw = (matched.get(index) ?? "").trim();
    const skipped =
      raw === USER_SKIPPED && !question.options.some((option) => option.label === USER_SKIPPED);
    if (!skipped) allSkipped = false;
    if (!raw || skipped) {
      return { questionId: question.id, answers: [] };
    }
    return {
      questionId: question.id,
      answers: pending.multiSelect[index] ? splitMultiSelectAnswer(raw, question.options) : [raw],
    };
  });
  if (allSkipped) {
    return { ...base, outcome: "aborted" };
  }

  return { ...base, outcome: "answered", answers };
}
