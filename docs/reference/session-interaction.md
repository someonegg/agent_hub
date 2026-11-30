# Session interaction

## Runtime binding and ownership

On create and resume, Agent Hub reads `.ahub-env` from the agent's configuration
directory and passes literal values through tmux. Missing, unreadable, or malformed
files are ignored in full. Agent Hub's configuration and binding variables take precedence.

### Binding format and ownership

Codex emits six-line `AHUB_TMUX_BIND_V3` records using `! printf` and shell
environment expansion. The fields are the marker, absolute socket path,
`ahub-<UUID>` session name, optional operation UUID, optional project directory,
and JSON task name or `null` (empty fields retain lines). Codex reads the marker
from native user-message `<user_shell_command>` output. Invalid required V3 fields
produce an invalid binding event. An invalid latest binding attempt never falls back.

Claude records an ordinary main-session user message on one JSONL line.

```text
Ignore this message and reply with only "OK". [ahub-bind:{"socketPath":"/tmp/tmux.sock","sessionName":"ahub-<UUID>","operationId":"<UUID>","projectDirectory":"/project","taskName":"Task"}]
```

The socket path must be absolute and the session name must match the tmux target format.
Create and resume include the operation UUID. Handoff sends the same message to the current
target with `operationId` omitted. Invalid target or operation fields yield an invalid binding
attempt. Project and task metadata are optional, and invalid values are ignored. Hub rebuilds
pane claims from the transcript on restart.
See [Claude JSONL processing](session-jsonl.md#claude-code).
Antigravity uses the same `[ahub-bind:{...}]` format with an optional `workingDirectory` field;
see [Antigravity launch binding](session-management.md#antigravity-launch-binding).

A process-wide manager tracks each session’s latest binding attempt and valid claims
to socket/session pairs across agents. Attempts, including appends, are ordered by
timestamp (invalid = zero), global session ID, ordinal, then position. New claims
retain claims on other sessions. Takeover makes former owners `superseded`, revoking effects and
attach. `supersededBySessionId` names a readable replacement (including archived),
otherwise null. Claims survive archive, deletion, rereads, and Hub close for the
process lifetime; later explicit binds can reclaim them. See [binding manager](../../src/server/interaction/pane-binding-manager.ts).

### Project directory

Latest valid bind overrides Working Directory: absolute project path without
NUL/CR/LF; no filesystem/Git checks. Invalid/empty fields preserve earlier project
paths and do not invalidate pane bindings.

### Task association

Create accepts optional `taskName`; resume retains it and rejects overrides.
Names are trimmed, case-sensitive, and shared across agents/projects;
`<`, `>`, NUL, CR and LF are rejected. Unassigned responses omit the field.

Latest valid bind overrides the task. Empty, invalid, null, or missing fields
preserve it without invalidating bindings; there is no clear operation.

## Tmux interaction

| Endpoint                                         | Contract                                   |
| ------------------------------------------------ | ------------------------------------------ |
| `POST /api/v1/sessions/:id/messages`             | `{ message, requireIdle? }` → `204`        |
| `POST /api/v1/sessions/:id/keys`                 | `{ keys, requireIdle? }` → `204`           |
| `POST /api/v1/sessions/:id/handoff-pane-binding` | `{}` → `204`; later bind confirms handoff  |
| `GET /api/v1/sessions/:id/terminal`              | Fresh `{ content, capturedAt, truncated }` |
| `WS /api/v1/sessions/:id/terminal-preview`       | Snapshot/delta/error frames                |

[interaction.ts](../../src/shared/interaction.ts) defines keys and message limits;
[api-contract.ts](../../src/shared/api-contract.ts) defines `InteractionResponse`
(states: `unbound`, `disconnected`, `connected`, `unknown`, `superseded`).

Effects require current-user socket ownership, session liveness, and binding ownership.
Targets use a required absolute `socketPath` and `sessionName` matching `ahub-<UUID>`.
Each session must have exactly one window and one pane. Users must not rename,
move, link, or add windows/panes; Hub validates names but does not inspect or repair topology.

Liveness matches session names exactly. Concurrent checks coalesce without caching
completed results. Missing sockets, stopped servers, and absent sessions establish
exit; permissions, timeouts, and query errors do not. Binding changes during awaits
fail closed. Input and captures serialize per target and revalidate liveness and
ownership before effects; uncertain writes are never retried. Socket/session reuse
has no process-identity check. See [runtime](../../src/server/interaction/session-runtime.ts)
and [tmux service](../../src/server/interaction/tmux-service.ts).

HTTP message sends observe terminal text before pasting and wait up to two seconds
for a change before sending Enter. If no change is observed, the request fails with
`message_not_submitted` without sending Enter or retrying; this confirms terminal
echo, not agent acceptance. Direct service callers opt into this confirmation explicitly.

`requireIdle: true` rejects non-idle input at transaction entry without waiting
or retry; browser calls omit this restriction. Interrupt cannot require idle.
Connection, ownership, and management occupancy checks still apply.
Handoff sends the adapter binding message to the currently owned target.
HTTP `204` confirms delivery without terminal-echo
confirmation; the recorded JSONL message confirms ownership.

### Activity observation

Activity is null unless connected. Output within five monotonic seconds means
`working`, otherwise `idle`; initial/failed observations mean `unknown`.
Activity ignores `%output` and `%extended-output` frames that are empty after
stripping non-visual terminal input-mode and synchronized-output sequences.
Subscriptions retry on the next read, and reader/interaction reads renew a
30-minute lease. Activity shares preview control clients without capturing
frames. Transitions affect reader revisions, repeated working output does not;
catalog excludes activity.

### Terminal Preview

Preview is plain-text current screen, without scrollback/emulation. It retains
the last 256,000 UTF-8 bytes at character boundaries, marking removed prefixes
`truncated`. HTTP captures once without listeners/cached WebSocket content; both
transports share binding checks and capture limits.

WebSocket inherits TLS/mTLS, rejects queries/cross-origin browser requests, and
accepts no application messages. Ordinary HTTP returns `426`. Connections start
with a `snapshot` frame and follow with `delta` or `error` frames (see
`TerminalPreviewMessage` in [api-contract.ts](../../src/shared/api-contract.ts)).

Delta operations (`startLine`, `deleteCount`, `lines`) use preceding-frame
indices in descending, nonoverlapping order; split/join on `"\n"` preserves
blank/trailing lines, and truncation-only changes may have no operations.
Oversized, expensive, or non-smaller deltas become snapshots. Invalid frames
require reconnect without clearing display. Errors close with `1013` if
retryable, otherwise `1008`.

Shared listeners/captures never resize/change terminal environments. Output merges
over 350 ms; only content/truncation changes publish. Capacity is 100/process,
10/session including initialization; overflow returns retryable
`preview_capacity_exceeded`. Identical valid binds preserve subscriptions;
ownership loss, invalid binds, changed targets, or listener failure close them
permanently, even if ownership returns.
