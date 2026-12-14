# Session CLI

## Output contract

Business commands default to human-readable stdout; diagnostics use stderr.
`--json` emits one compact result or `{ "error": { "code", "message" } }` plus
newline; help stays text. Argument/validation/dispatch errors use `invalid_arguments`;
other resource failures use `command_failed`. Session connection errors use
`query_failed`; local validation fails before requests.

## Client behavior and timeouts

`ahub-cli session` (and `project`/`agent` catalog commands) is a stateless HTTP
client targeting a single-machine Hub or standalone Node (`/api/v1/...`), not a
multi-node Hub proxy, without native-history access, direct tmux control, server
discovery/startup, or persisted recovery state.
URL precedence: `--url`, `AGENT_HUB_URL`, `http://127.0.0.1:4173`.
HTTP/HTTPS are supported; HTTPS uses Node.js verification and `NODE_EXTRA_CA_CERTS`.

For commands with an overall deadline, `--timeout` covers stdin, HTTP requests,
operation polling, and readiness checks.

| Command                                 | Default timeout                                  |
| --------------------------------------- | ------------------------------------------------ |
| `create --worktree`                     | 120 seconds                                      |
| `create` without `--worktree`, `resume` | 60 seconds                                       |
| `exit`, `archive`, `delete`             | 45 seconds                                       |
| `inspect --follow`                      | 30 seconds [per request](#continuous-inspection) |
| All other commands                      | 15 seconds                                       |

Lifecycle commands wait for the backend operation to finish. `create` and
`resume` also wait for the session to become live, connected, and idle.

| Exit code | Meaning                                                       |
| --------- | ------------------------------------------------------------- |
| `0`       | Success                                                       |
| `1`       | Definite failure, including queries                           |
| `2`       | Submitted write may have taken effect but remains unconfirmed |

Interruptions, disconnects, deadlines, polling failures, and unknown results
never resubmit or cancel mutations.

## Public results

CLI output uses explicit whitelists independent of HTTP response types. It omits
operation/request IDs and attach commands. Inspect exposes the owned tmux target.
Launch errors retain `sessionId` and `tmux` inside `error` (unknown values are null),
including readiness timeouts. Exact fields and text formatting live in
[session-output.ts](../../src/server/cli/session-output.ts).

| Command       | Result                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------- |
| `list`        | `{ sessions }`: identity, title, status, agent, project, update time, optional task           |
| `inspect`     | `{ session, interaction, items, total }`                                                      |
| `terminal`    | `{ content, truncated, capturedAt }`                                                          |
| Input/handoff | `{ sessionId, status: "sent" }`                                                               |
| Lifecycle     | `{ sessionId, status: "succeeded" }`; create/resume also include `nativeSessionId` and `tmux` |

`--project` filters project association, not launch/worktree location. Explicit IDs
go directly to endpoints without catalog lookup. Nullable metadata remains
null; absent task names remain omitted. Inspect includes the owning agent's nickname
and current interaction, with `tmux: { socketPath, sessionName } | null`.

Items retain message Markdown and user-input content. Plans and input requests
include `inputHint`; answered responses flatten selections into `answers: string[]`
in question/answer order. Text output preserves full content, flattening whitespace
only in summaries/tables. See [ahub-ctrl](../../skills/ahub-ctrl/SKILL.md#choose-actions-by-session-state)
for the input workflow.

## Continuous inspection

`inspect` reads the latest 10 items by default (`--limit` 1–1000). Use `--after`
to read newer messages or `--before` to read earlier ones. `--before` is exclusive
with `--after` and `--follow`. Follow drains forward pages, then long-polls.
`--count` requires follow and counts rounds, including empty/`204` rounds; the last
round drains all pages. Otherwise it runs until canceled, including idle or
disconnected periods. `--timeout` is per request (default 30 seconds), with no
overall deadline; stopping observation does not stop the session.

The first result prints unconditionally; later results require new visible items
or changed session/interaction state excluding `updatedAt`. JSON is NDJSON using
the inspect shape with each page's incremental items. Nonadvancing pagination,
API/network errors, or request timeouts exit `1`. Ctrl+C cancels reads/timers
and exits normally.

## Input policy

`send` rejects a leading `/` unless `--force`: both `--message` and `--stdin`
check only the first character, without trimming or checking subsequent lines.
This guard does not apply to HTTP.

Messages and ordinary keys default to `requireIdle: true`; `--force` disables it.
`interrupt` and `handoff` skip the idle check. Connection, ownership, and
management occupancy checks apply to all operations.

`keys <id> clearInput` sends Ctrl+E then Ctrl+U to clear pending CLI input.
`send` runs `clearInput` before pasting and `interrupt` runs it before Esc.
