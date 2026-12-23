import type { SessionDetail, SessionSummary, TimelineItem } from "./domain.js";
import type { PermissionMode } from "./permission-mode.js";
import type { SessionEffort } from "./session-launch-overrides.js";

export * from "./interaction.js";

declare const revisionBrand: unique symbol;
export type UpdateRevision = string & { readonly [revisionBrand]: true };

export interface ApiError {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

export type SessionListQuery =
  | { wait?: false; revision?: never; sessionId?: string; sessionRevision?: never }
  | { wait: true; revision: string; sessionId?: string; sessionRevision?: UpdateRevision };

export interface SessionProject {
  directory: string;
}

export interface SessionAgent {
  runtimeName: string;
  management?: { archive: boolean };
  nickname: string;
}

export interface SessionListResponse {
  agents: SessionAgent[];
  revision: string;
  projects: SessionProject[];
  sessions: SessionSummary[];
  /** Present only when the request includes sessionId; null means the session does not exist. */
  sessionDetail?: SessionDetailResponse | null;
}

export interface SessionDetailUpdateResponse {
  sessionDetail: SessionDetailResponse | null;
}

export type SessionWatchResponse = SessionListResponse | SessionDetailUpdateResponse;

export interface SessionDetailResponse {
  session: SessionDetail;
  interaction: InteractionResponse;
  revision: UpdateRevision;
  total: number;
}

interface SessionMessagesBaseQuery {
  limit?: number;
  after?: number;
}

export type SessionMessagesWaitQuery = SessionMessagesBaseQuery & {
  before?: never;
  wait: true;
  revision: UpdateRevision;
};

export type SessionMessagesQuery =
  | (SessionMessagesBaseQuery & { before?: number; wait?: false; revision?: never })
  | SessionMessagesWaitQuery;

export interface SessionMessagesResponse extends SessionDetailResponse {
  items: TimelineItem[];
}

export interface TerminalResponse {
  content: string;
  truncated: boolean;
  capturedAt: string;
}

export type InteractionState = "unknown" | "unbound" | "disconnected" | "connected" | "superseded";
export type InteractionActivity = "working" | "idle" | "unknown" | null;

export type TmuxTarget = { socketPath: string; sessionName: string };

export type InteractionResponse =
  | { supported: false; tmux?: TmuxTarget | null; attachCommand: string | null }
  | {
      supported: true;
      tmux?: TmuxTarget | null;
      state: InteractionState;
      activity: InteractionActivity;
      contextCommand?: string;
      supersededBySessionId: string | null;
      attachCommand: string | null;
    };

export interface TerminalPreviewSnapshot {
  revision: string;
  content: string;
  truncated: boolean;
  capturedAt: string;
}

export interface LineOperation {
  startLine: number;
  deleteCount: number;
  lines: string[];
}

export type TerminalPreviewFrame =
  | ({ type: "snapshot" } & TerminalPreviewSnapshot)
  | {
      type: "delta";
      baseRevision: string;
      revision: string;
      operations: LineOperation[];
      truncated: boolean;
      capturedAt: string;
    };

export interface TerminalPreviewError {
  type: "error";
  code: string;
  message: string;
  retryable: boolean;
}

export type TerminalPreviewMessage = TerminalPreviewFrame | TerminalPreviewError;

export interface HubOperation {
  mode?: "new" | "resume";
  target?: { socketPath: string; sessionName: string };
  phase:
    | "sending_exit"
    | "waiting_exit"
    | "archiving"
    | "confirming_archive"
    | "deleting"
    | "confirming_delete"
    | null;
  attachCommand: string | null;
  operationId: string;
  type: "create" | "exit" | "archive" | "delete";
  status: "pending" | "succeeded" | "failed" | "unknown";
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}
export type CreateSessionRequest =
  | {
      resumeSessionId: string;
      agent?: never;
      projectDirectory?: never;
      taskName?: never;
      workingDirectory?: never;
      worktree?: never;
      permissionMode?: PermissionMode;
      model?: string;
      effort?: SessionEffort;
      requestId: string;
    }
  | {
      resumeSessionId?: never;
      agent?: string;
      projectDirectory: string;
      taskName?: string;
      workingDirectory?: string;
      worktree: boolean;
      permissionMode?: PermissionMode;
      model?: string;
      effort?: SessionEffort;
      requestId: string;
    };

export interface CapabilitiesResponse {
  hosting: boolean;
}

export interface ArtifactSummary {
  id: string;
  title: string;
  updatedAt: string;
  url: string;
}

export interface ArtifactsResponse {
  projects: { directory: string; artifacts: ArtifactSummary[] }[];
}

export interface DiffResponse {
  id: string;
  title: string;
  createdAt: string;
  url: string;
  raw: string;
}

export type TextFilePreviewKind = "markdown" | "json" | "text";
export type InlineFilePreviewKind = "audio" | "video" | "pdf" | "image";
export type FilePreviewKind = TextFilePreviewKind | InlineFilePreviewKind;

export interface HostedFileInfo {
  id: string;
  filename: string;
  title: string;
  size: number;
  createdAt: string;
  url: string;
  downloadUrl: string;
}

export type FilePreviewResponse =
  | (HostedFileInfo & {
      preview: TextFilePreviewKind;
      content: string;
    })
  | (HostedFileInfo & {
      preview: InlineFilePreviewKind | null;
      content: null;
    });
