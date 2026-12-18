import type { SessionContextWindow } from "../../../shared/domain.js";
import type {
  DomainDiagnostic,
  DomainSession,
  DomainSessionOrigin,
  DomainTimelineRecord,
  NormalizedSession,
} from "../../domain/session-domain.js";
import { normalizeSessionTitle, sessionTitleFromMarkdown } from "../../domain/session-text.js";
import type { DecodedRecord } from "../shared/jsonl-decoder.js";
import { isObject } from "../shared/jsonl-decoder.js";
import { MAX_SESSION_DIAGNOSTICS } from "../shared/limits.js";
import type { SessionMetadata } from "./identity-resolver.js";
import { codexInteraction } from "./interaction-parser.js";
import { eventMessage } from "./message-normalizer.js";
import { type ParsedResponseItem, parseResponseItem } from "./response-item-parser.js";
import type { RolloutDescriptor } from "./rollout-descriptor.js";
import {
  type NormalizedUserInput,
  normalizeUserInputRequest,
  normalizeUserInputResponse,
  type UserInputRequest,
} from "./user-input-normalizer.js";
import { nonEmptyString } from "./value-readers.js";

type EmitItem = (
  item: NonNullable<ReturnType<typeof eventMessage>> | NormalizedUserInput["item"],
) => void;

export interface SessionNormalizer {
  create(descriptor: RolloutDescriptor): SessionNormalizerState;
  append(
    state: SessionNormalizerState,
    records: readonly DecodedRecord[],
    decoderDiagnostics: readonly DomainDiagnostic[],
  ): SessionNormalizerState;
  materialize(
    state: SessionNormalizerState,
    metadata: SessionMetadata & { readonly threadId: string },
    origin: DomainSessionOrigin,
  ): NormalizedSession;
}

export interface SessionNormalizerState {
  readonly descriptor: RolloutDescriptor;
  readonly timeline: readonly DomainTimelineRecord[];
  readonly pendingUserInputRequests: ReadonlyMap<string, UserInputRequest>;
  readonly decoderDiagnostics: readonly DomainDiagnostic[];
  readonly normalizerDiagnostics: readonly DomainDiagnostic[];
  readonly hasFirstUserMessage: boolean;
  readonly firstUserTitle: string | null;
  readonly contextWindow: SessionContextWindow | null;
  readonly contextWindowMaxTokens: number | null;
}

export class DefaultSessionNormalizer implements SessionNormalizer {
  create(descriptor: RolloutDescriptor): SessionNormalizerState {
    return {
      descriptor,
      timeline: [],
      pendingUserInputRequests: new Map(),
      decoderDiagnostics: [],
      normalizerDiagnostics: [],
      hasFirstUserMessage: false,
      firstUserTitle: null,
      contextWindow: null,
      contextWindowMaxTokens: null,
    };
  }

  append(
    state: SessionNormalizerState,
    records: readonly DecodedRecord[],
    decoderDiagnostics: readonly DomainDiagnostic[],
  ): SessionNormalizerState {
    const nextDecoderDiagnostics = decoderDiagnostics.slice(0, MAX_SESSION_DIAGNOSTICS);
    const decoderDiagnosticsUnchanged = sameDiagnostics(
      state.decoderDiagnostics,
      nextDecoderDiagnostics,
    );
    if (records.length === 0 && decoderDiagnosticsUnchanged) {
      return state;
    }

    const items: DomainTimelineRecord[] = [];
    const pendingUserInputRequests = new LazyMap(state.pendingUserInputRequests);
    const normalizerDiagnostics = [...state.normalizerDiagnostics];
    const contextState = {
      contextWindow: state.contextWindow,
      maxTokens: state.contextWindowMaxTokens,
    };
    const emit: EmitItem = (item) => {
      const ordinal = state.timeline.length + items.length + 1;
      const prefix = item.kind === "message" ? "message" : "user-input";
      items.push({ ...item, id: `${prefix}-${ordinal}`, ordinal });
    };
    for (const record of records) {
      consumeRecord(record, emit, pendingUserInputRequests, normalizerDiagnostics, contextState);
    }

    let hasFirstUserMessage = state.hasFirstUserMessage;
    let firstTitle = state.firstUserTitle;
    for (const item of items) {
      if (!hasFirstUserMessage && item.kind === "message" && item.role === "user") {
        hasFirstUserMessage = true;
        firstTitle = sessionTitleFromMarkdown(item.markdown);
      }
    }

    return {
      ...state,
      timeline: items.length === 0 ? state.timeline : [...state.timeline, ...items],
      pendingUserInputRequests: pendingUserInputRequests.result,
      decoderDiagnostics: decoderDiagnosticsUnchanged
        ? state.decoderDiagnostics
        : nextDecoderDiagnostics,
      normalizerDiagnostics,
      hasFirstUserMessage,
      firstUserTitle: firstTitle,
      contextWindow: contextState.contextWindow,
      contextWindowMaxTokens: contextState.maxTokens,
    };
  }

  materialize(
    state: SessionNormalizerState,
    metadata: SessionMetadata & { readonly threadId: string },
    origin: DomainSessionOrigin,
  ): NormalizedSession {
    const diagnostics = combinedDiagnostics(state);
    const warningCount = diagnostics.filter((diagnostic) => diagnostic.severity !== "info").length;
    const title =
      normalizeSessionTitle(metadata.title) ?? state.firstUserTitle ?? "Untitled session";
    const session: DomainSession = {
      id: state.descriptor.id,
      sourceId: metadata.threadId,
      origin,
      title,
      workingDirectory: metadata.workingDirectory,
      projectDirectory: metadata.projectDirectory,
      contextWindow: state.contextWindow,
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt,
      archived: metadata.archived,
      warningCount,
      diagnostics,
    };
    return {
      session,
      timeline: state.timeline,
      interaction: codexInteraction(),
    };
  }
}

function combinedDiagnostics(state: SessionNormalizerState): readonly DomainDiagnostic[] {
  const remaining = MAX_SESSION_DIAGNOSTICS - state.decoderDiagnostics.length;
  return [...state.decoderDiagnostics, ...state.normalizerDiagnostics.slice(0, remaining)];
}

function sameDiagnostics(
  left: readonly DomainDiagnostic[],
  right: readonly DomainDiagnostic[],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        item.code === candidate.code &&
        item.severity === candidate.severity &&
        item.message === candidate.message &&
        item.ordinal === candidate.ordinal
      );
    })
  );
}

interface MapOperations<K, V> {
  set(key: K, value: V): void;
  delete(key: K): boolean;
}

class LazyMap<K, V> implements MapOperations<K, V> {
  #copy?: Map<K, V>;
  constructor(private readonly original: ReadonlyMap<K, V>) {}
  get result(): ReadonlyMap<K, V> {
    return this.#copy ?? this.original;
  }
  set(key: K, value: V): void {
    if (this.result.has(key) && this.result.get(key) === value) return;
    (this.#copy ??= new Map(this.original)).set(key, value);
  }
  delete(key: K): boolean {
    if (!this.result.has(key)) return false;
    return (this.#copy ??= new Map(this.original)).delete(key);
  }
}

interface ContextWindowTracker {
  contextWindow: SessionContextWindow | null;
  maxTokens: number | null;
}

function consumeRecord(
  record: DecodedRecord,
  emit: EmitItem,
  pendingUserInputRequests: MapOperations<string, UserInputRequest>,
  diagnostics: DomainDiagnostic[],
  contextState: ContextWindowTracker,
): void {
  const timestamp = nonEmptyString(record.value.timestamp);
  const payload = record.value.payload;
  if (!isObject(payload)) {
    if (typeof record.value.type !== "string")
      appendDiagnostic(diagnostics, {
        code: "unknown_record",
        severity: "info",
        message: "A record without a recognized type was reduced to a safe diagnostic.",
        ordinal: record.ordinal,
      });
    return;
  }
  if (record.value.type === "response_item") {
    consumeParsedResponse(
      parseResponseItem(timestamp, payload),
      emit,
      pendingUserInputRequests,
      diagnostics,
      record.ordinal,
    );
  } else if (record.value.type === "event_msg") {
    consumeEventContextWindow(payload, contextState);
    const message = eventMessage(timestamp, payload);
    if (message) emit(message);
  }
}

function positiveTokenCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const count = Math.trunc(value);
  return count > 0 ? count : null;
}

function consumeEventContextWindow(
  payload: Record<string, unknown>,
  contextState: ContextWindowTracker,
): void {
  if (payload.type === "task_started") {
    const maxTokens = positiveTokenCount(payload.model_context_window);
    if (maxTokens !== null) {
      contextState.maxTokens = maxTokens;
      if (contextState.contextWindow && contextState.contextWindow.maxTokens !== maxTokens) {
        contextState.contextWindow = { ...contextState.contextWindow, maxTokens };
      }
    }
    return;
  }
  if (payload.type !== "token_count" || !isObject(payload.info)) return;
  const maxTokens = positiveTokenCount(payload.info.model_context_window) ?? contextState.maxTokens;
  if (maxTokens !== null) contextState.maxTokens = maxTokens;
  const lastUsage = payload.info.last_token_usage;
  if (!isObject(lastUsage)) return;
  const currentTokens = positiveTokenCount(lastUsage.input_tokens);
  if (currentTokens === null) return;
  contextState.contextWindow = { currentTokens, maxTokens };
}

function appendDiagnostic(diagnostics: DomainDiagnostic[], diagnostic: DomainDiagnostic): void {
  if (diagnostics.length < MAX_SESSION_DIAGNOSTICS) {
    diagnostics.push(diagnostic);
  }
}

function consumeParsedResponse(
  parsed: ParsedResponseItem,
  emit: EmitItem,
  pendingUserInputRequests: MapOperations<string, UserInputRequest>,
  diagnostics: DomainDiagnostic[],
  physicalOrdinal: number,
): void {
  switch (parsed.kind) {
    case "tool_output": {
      if (pendingUserInputRequests.delete(parsed.value.callId)) {
        addUserInput(normalizeUserInputResponse(parsed.value), emit, diagnostics, physicalOrdinal);
      }
      break;
    }
    case "user_input_request":
      pendingUserInputRequests.set(parsed.value.callId, parsed.value);
      addUserInput(normalizeUserInputRequest(parsed.value), emit, diagnostics, physicalOrdinal);
      break;
    case "ignored":
      break;
  }
}

function addUserInput(
  accumulated: NormalizedUserInput,
  emit: EmitItem,
  diagnostics: DomainDiagnostic[],
  physicalOrdinal: number,
): void {
  emit(accumulated.item);
  if (accumulated.malformed) {
    appendDiagnostic(diagnostics, {
      code: "invalid_user_input",
      severity: "warning",
      message: "A request_user_input call or output had an unsupported payload shape.",
      ordinal: physicalOrdinal,
    });
  }
}
