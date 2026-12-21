# Session management

## Asynchronous management

| Endpoint                              | Body / result                                                                                                                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/sessions`               | New: `{ agent?, projectDirectory, workingDirectory?, taskName?, worktree, permissionMode?, model?, effort?, requestId }`; resume: `{ resumeSessionId, permissionMode?, model?, effort?, requestId }` → `202` operation |
| `POST /api/v1/sessions/:id/exit`      | `{}` → `202` operation                                                                                                                                                                                                 |
| `POST /api/v1/sessions/:id/archive`   | `{}` → `202` operation                                                                                                                                                                                                 |
| `DELETE /api/v1/sessions/:id`         | `{}` → `202` operation                                                                                                                                                                                                 |
| `GET /api/v1/operations/:operationId` | Current operation                                                                                                                                                                                                      |

Creation requires `projectDirectory`; optional `workingDirectory` defaults to it.
The adapter validates both as absolute existing local directories and resolves
symlinks, without checking Git relationships. The working directory controls
process launch; the project directory controls binding and association checks.
Idempotency includes both directories, normalized task name, and launch options;
omitted working directory equals an explicit project directory. `worktree` is
an independent agent launch option.

## Operation model

`HubOperation` ([api-contract.ts](../../src/shared/api-contract.ts)) tracks
`type` (`create | exit | archive | delete`), `status` (`pending | succeeded |
failed | unknown`), launch `mode` (`new | resume`), and lifecycle `phase`:
`sending_exit` / `waiting_exit` for exit, plus `archiving` / `confirming_archive`
or `deleting` / `confirming_delete`.

## Idempotency and conflicts

Request IDs: 8–128 letters/digits/underscores/hyphens. Identical launch IDs/arguments
coalesce through execution and 30-minute terminal retention; changed arguments
return `409`. Different IDs permit concurrent project creation. Resume/lifecycle
share session occupancy: identical lifecycle operations coalesce, conflicts return
`409` without queuing. Different IDs cannot concurrently resume one session.

## Execution and confirmation

Delete is required; archive is optional. Public agent archive capability derives from
method presence. Unsupported archive HTTP requests return `409 operation_not_supported`;
lifecycle execution repeats the check before resolving targets, exiting, or invoking native effects.

### Create and resume

Create and resume use the same launch flow; equal directory inputs share resolution.
Confirmation requires the operation marker, expected target and project, and a
live owned binding within 60 seconds after launch.
Resume additionally requires the original unarchived, valid native identity.

Resume permits no binding, confirmed exit, or explicit transfer; invalid or
uncertain bindings deny it. It occupies the session, refreshes the source once,
records a binding baseline, and evaluates runtime once. Prelaunch rechecks
binding/operation validity without another external scan or filesystem/tmux atomicity.
Working Directory is tried before Project Directory: invalid paths are skipped;
fallback is allowed only for missing/non-directory paths. Launch retains the
original project association and rejects agent/projectDirectory/workingDirectory/worktree
overrides. Unbound sessions require the original process to have exited.

Codex launches `ahub-<operationId>` with the runtime flags below and an initial
native `! printf ...` binding command; its recorded output supplies the marker and
project/task association. See [Claude launch binding](#claude-launch-binding) and
[Antigravity launch binding](#antigravity-launch-binding) for their initial prompts.
Attach becomes available after 30 seconds using the known target or configured
socket/deterministic session name, and survives timeout. Confirmed no-launch tmux
errors produce `failed`; launch timeout, malformed success, and post-launch errors
produce `unknown`, without retry or teardown.

### Exit

Exit validates the latest binding and controls the whole tmux session, including
manual binds, while retaining history. Unbound succeeds; missing fails; archived
sessions use the same checks. Query errors or ownership changes produce `unknown`.

Exit sends adapter-defined exit steps, Ctrl-D, then one targeted `kill-session`
if still running. Each step checks cancellation and ownership/state; natural
exit stops further input. Forced close still requires absence confirmation
within the 30-second exit budget.
See [ADR-112](../adr/0112-separate-exit-from-history-management.md).

### Archive and delete

Both operations refresh the source. Archive succeeds immediately for an archived
session, as does Delete for an absent session. Otherwise both validate native
identity before Exit, invoke the owning adapter once, and confirm archive state
or absence. Exit, history changes, and confirmation have separate 30-, 25-, and
30-second budgets. Successful snapshots may skip unreadable data and confirm
absence. Failed snapshots cannot confirm absence.

Claude and Antigravity store archived history in
`ahub_archived_sessions/<UUID>.jsonl` under the adapter's configured home,
replacing any existing archive for the same UUID. Permanent deletion removes
archived history. Antigravity preserves user-facing artifacts and removes the
live transcript only after native cleanup succeeds or a complete native list
confirms absence.

Occupancy blocks ordinary input/handoff with `409 session_busy`; archive/delete
hold it through confirmation. Native identity validation, directory resolution,
history effects, and exit steps belong to the owning adapter; shutdown reuses
the exit flow. See [operation-service.ts](../../src/server/management/operation-service.ts).

## Runtime CLI compatibility

Adapters require authenticated runtime CLIs on `PATH`:

| Runtime     | Create and resume                                                                      | Launch options                                                                                                              | History management                                                                                       |
| ----------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Codex       | Interactive `codex` and `codex resume <UUID>`, both with `--no-daemon --no-alt-screen` | `--worktree`; Auto: `--approve-for-me`; YOLO: `--yolo`; `--model=<name>`; `-c model_reasoning_effort="<level>"`             | `codex archive <UUID>` and `codex delete <UUID> --force`                                                 |
| Claude Code | Interactive `claude` and `claude --resume <UUID>`                                      | `--worktree`; Auto: `--permission-mode auto`; YOLO: `--dangerously-skip-permissions`; `--model=<name>`; `--effort <level>`  | Local file archive and delete                                                                            |
| Antigravity | Interactive `agy -i <binding>` and `agy --resume <UUID> -i <binding>`                  | Hub-managed Git worktree; Auto: `--mode auto`; YOLO: `--dangerously-skip-permissions`; `--model=<name>`; `--effort <level>` | Local archive, `agy conversations clean --yes <UUID>`, and `agy conversations list --limit 0` (fallback) |

Optional `model` accepts any non-empty string without NUL bytes; optional `effort`
accepts `low`, `medium`, `high`, `xhigh`, or `max`.

For create and resume, Agent Hub disables Codex startup tooltips, Claude Code
spinner tips and prompt predictions, and Antigravity generation tips for the
launched process only.

When invoking runtime CLI commands (create, resume, archive, and delete), Agent
Hub reads `.ahub-env` from the agent's configuration directory and passes literal
values to the process. Missing, unreadable, or malformed files are ignored in
full. Agent Hub's configuration and binding variables take precedence.

With `--trust-workspace-for-session`, local Create and Resume override native
workspace trust for the launch, including in Default permission mode. Codex
passes the associated project directory via `-c` when available and lets Codex
resolve related worktrees. This can supersede an explicit Codex `untrusted`
entry for the project. Antigravity passes `--settings` with a
`trustedWorkspaces` list containing the launch directory and any distinct
associated project directory. The flag defaults to off and belongs on the
server that launches the runtime, including a remote node.

Implementations: [Codex](../../src/server/adapters/codex/session-manager.ts),
[Claude](../../src/server/adapters/claude/session-manager.ts),
[Antigravity](../../src/server/adapters/agy/session-manager.ts).

### Claude launch binding

Claude creates a placeholder `ahub-<operationId>` session to obtain its
canonical tmux socket path, then starts `claude` (or `claude --resume <UUID>`)
with the launch options and the binding message as the first positional argument
(using `--` before it when `--worktree` is set). Confirmed pre-start failures
clean up the placeholder session. Confirmation checks the persisted binding's
target, project, pane ownership, and (for resume) original session identity
independently of the model's reply.

### Antigravity launch binding

With Worktree enabled on create, the Agy adapter checks out the launch
checkout's committed HEAD in detached mode and runs the session in
`worktrees/<operationId>/` under the launching node's `--home-dir` (default
`~/.agent-hub`). The session retains its project association. Launch failures, exit,
archive, and delete retain the worktree.

The binding is an independent `[ahub-bind:{...}]` message (see
[`binding-message.ts`](../../src/server/adapters/agy/binding-message.ts)) passed with
`-i`. Besides the Claude fields it carries `workingDirectory`, because the
transcript has no `cwd`. Resume reuses the same identity. The bind reply (`OK`) is
hidden even when `--resume` inserts a system message between request and reply.

## Tracking and recovery

Tracking continues without clients. Timeout produces `unknown` without undoing
commands. Immutable terminal results release execution/occupancy and retain launch
deduplication for 30 minutes. Hung observations cannot block cleanup; late
continuations check activity. Restart loses tracking, leaving tmux running.
Unknown launches retain target/attach; same request ID retrieves retained results.
A new ID can launch after normal checks even if the earlier launch still runs.
See [browser requests and recovery](web-client.md#requests-and-recovery) for
client tracking and request ID reuse.
