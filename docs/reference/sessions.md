# Sessions

IDs and revisions are opaque strings. Message ordinals start at 1 and are contiguous.

## Sources and identity

### Discovery and caching

| Runtime     | Sources                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | `rollout-*.jsonl` under `sessions/` and `archived_sessions/`; advisory titles from `session_index.jsonl`                                                              |
| Claude      | `projects/<project>/<UUID>.jsonl` and `ahub_archived_sessions/<UUID>.jsonl`; main sessions only, excluding native shell commands/output                               |
| Antigravity | `brain/<UUID>/.system_generated/logs/transcript_full.jsonl` and `ahub_archived_sessions/<UUID>.jsonl`; only sessions whose first user message is an Agent Hub binding |

Codex follows trusted-directory symlinks through depth 8 (root = 0), without
cycle detection or real-path deduplication. Logical paths determine order/cache keys.
Reading does not modify native history. Parsing rules live in
[JSONL processing](session-jsonl.md).

Ordinary sessions cache by relative path, size, and `mtimeMs`; unchanged keys
(including permission-only changes) skip reads. Growth reuses decoded prefixes
when SHA-256 probes match the first 4 KiB and up to 4 KiB before the previous EOF.
One handle reads to observed EOF from the last committed newline. Restart,
truncation, detected same-size changes, or probe mismatch force full decoding.
Checkpoints are process-local; middle rewrites preserving probes can escape detection
([ADR-102](../adr/0102-use-immutable-incremental-session-snapshots.md)). Loaded archives
remain cached until restart/restoration; discovery, removal, metadata refresh,
and failed-load retries continue.

Codex excludes auxiliary rollouts before normalization/binding extraction. The
shared decoder checks up to 64 KiB of complete records, continuing on the same
handle/parser to observed EOF as needed. Auxiliary/duplicate exclusions persist
by relative path until observed removal or source rebuild; edits or loss of the
accepted original do not clear them
([ADR-115](../adr/0115-retain-codex-path-exclusions.md)).

### Session identity

Native IDs are agent-scoped. Adapters publish nonempty native IDs; management
format validation belongs to the owning adapter. Codex rollouts with missing or
blank IDs are skipped with a bounded source warning and retried on every refresh.

Duplicates retain the accepted readable rollout, otherwise the first fully
readable candidate in logical path order. Codex caches confirmed duplicate
exclusions as described above. Claude identifies candidates by filename before
decoding and reloads changed candidates and replacements; missing paths leave
its caches.

### Adapter publication and diagnostics

Adapters publish deeply immutable snapshots with source-local unique IDs;
aggregation asserts uniqueness only in `development`/`test`. Unchanged source
signatures return the same snapshot; reused references mean unchanged content.
Binding events describe the decoded batch; project/task metadata accumulates.
Registration requires independently unique, nonempty `instanceKey` and `agent`.
See [adapter types](../../src/server/domain/session-domain.ts).

Diagnostics are log-only: deduplicated, bounded, skipped on cache hits, and unable
to interrupt work. Refresh telemetry has no HTTP API. `ENOENT`, `EACCES`, `EPERM`,
`ESTALE`, `EISDIR`, `ENOTDIR`, and `ELOOP` skip/diagnose unreadable portions;
missing scan roots are normal, other errors propagate. Successful snapshots do
not guarantee complete filesystem coverage.

HTTP session IDs use `[A-Za-z0-9_-]{20,100}`, distinct from native IDs.

### Agent identity and routing

An Agent owns configuration, Skills, memory, and model settings. Codex, Claude
Code, and Antigravity are Runtimes. Catalog agents expose `nickname`, `runtimeName`,
and management capabilities. Session origins expose `agent`, `runtimeName`,
`sourceType`, and nullable `runtimeVersion`. They omit `formatVersion`.

Public nicknames route requests; configured absolute paths namespace identities.
Renaming/reordering preserves session IDs; moving agent directories changes them.
Projects merge by directory across agents; agent paths remain private.

Defaults configure `codex=~/.codex` and `claude=~/.claude` (Codex first unless
`~/.codex` is absent), plus `agy=~/.gemini/antigravity-cli` when that directory
exists. Any explicit agent replaces all defaults in argument order; nickname
`default` has no special meaning, and at most one `--agy-agent` is allowed because
`agy` has a fixed data directory. Creation uses the first nickname when omitted;
unknown nicknames return `400`, request-ID reuse across agents `409`.
Operations use the owning CLI/environment: `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or
the fixed Antigravity directory `~/.gemini/antigravity-cli`.
See [Multiple agents](../usage.md#multiple-agents).

## Conversation model

Adapters publish immutable `NormalizedSession` metadata, ordered `timeline`, and
optional interaction configuration. HTTP `SessionSummary`/`SessionDetail` combine
source facts with observed runtime status and resume availability.

`TimelineItem` is shared by adapters and HTTP reads. Every item has `id`, `ordinal`,
and `timestamp`:

- `message`: `role` (`user | assistant`), `phase` (`update | response | null`),
  `itemType` (`plan | null`), and `markdown`. Plans are assistant responses.
  For assistant messages, `update` marks interim progress, `response` marks a
  completion report (typically zero or more `update`s then a `response`), and
  `null` means phase is unavailable.
- `user_input`: `callId`, `stage`, and either request questions (IDs, headers,
  text, options) or response `outcome`: `answered` (question-scoped answers),
  `aborted`, or `unavailable` (summary). The browser pairs cards by `callId`.

See [domain types](../../src/shared/domain.ts) and
[JSONL processing](session-jsonl.md).

## Catalog

`GET /api/v1/sessions` returns a complete `SessionListResponse` snapshot
(`revision`, `agents` including empty agents, `projects`, `sessions`; see
[api-contract.ts](../../src/shared/api-contract.ts)). Clients filter and group
locally. Catalog reads resolve titles from the owning agent’s valid
`thread_name` (falling back to the original title); missing directories yield
`projectDirectory: null`.

Catalog and message reads accept `wait` (`true` or `false`, default `false`).
Send `revision` (43-character base64url) exactly when `wait=true`.
Catalog reads accept an optional opaque `sessionId` to include `sessionDetail`
in the response. A missing session yields `sessionDetail: null` with HTTP `200`.
The optional `sessionRevision` (43-character base64url) requires both `wait=true`
and `sessionId`. Omitting it when watching a session makes the watch return
immediately. Invalid or extra queries return `400`. Plain reads and `HEAD` skip
the wait.

| Catalog long poll                              | Result                                                  |
| ---------------------------------------------- | ------------------------------------------------------- |
| Catalog `revision` differs                     | `200` snapshot (includes `sessionDetail` when watching) |
| Only the watched session changes or is missing | `200` `{ sessionDetail }`                               |
| Unchanged after 25 seconds                     | Bodyless `204`                                          |
| Over 100 waiters                               | `429`, `Retry-After: 2`                                 |

Waiters share a 1.5-second probe that stops when idle; disconnect or shutdown
releases waiters. Watched `sessionId` reads are deduplicated per probe round, and
per-session read failures fail only waiters watching that session. Catalog
revisions cover agents, titles, projects, task associations, and effective runtime status.
Timestamps, conversation content, and diagnostics are excluded.

Status is `normal | live | archived`: archive wins; Live requires an observed
living, owned tmux session. Normal does not authorize Resume. Runtime checks coalesce
concurrent observations and bound socket concurrency; errors revoke Live and resume.

## Conversation reads

`GET /api/v1/sessions/:id/messages` is the single conversation read endpoint.
Queries also accept `after` or `before` (exclusive, nonnegative safe integers)
and `limit` (1–1000, default 100). `before` cannot be combined with `wait=true`.
`GET /api/v1/sessions/:id` returns `{ session, interaction, revision, total }`
and accepts no query parameters. Message reads add `items` in ascending order.

With no cursor, reads return the latest messages. To continue forward from a
nonempty page, use its last ordinal as `after` until it equals `total`. To read
earlier messages, use the first ordinal as `before` until it equals 1.
The 4 MiB item budget fills forward for `after` and backward for tail and
`before` reads. A nonempty range always yields at least one item.

With `wait=true`, backlog or a changed `revision` returns immediately. A
matching `revision` with no new messages waits up to 25 seconds before bodyless
`204`. Probes run every 1.5 seconds with capacity 100/process and
10/session; overflow returns `429` and `Retry-After: 2`. Disconnect, timeout, and
shutdown release capacity. Concurrent same-session probes share immutable source
and runtime observations; pagination remains request-specific. Each response
uses one runtime observation for status and interaction; interaction effects
revalidate observations before acting.

`revision` covers `session` (excluding `updatedAt` and `contextWindow`), `interaction`, and `total`;
it does not validate history content. `session.contextWindow` (`{ currentTokens, maxTokens }`)
is optional advisory token-usage metadata omitted when unavailable. `after > total` and `before > total + 1`
return `400 ordinal_out_of_range`.
Terminal Preview has an independent revision protocol.

Resume availability is `session.resume: { allowed, reason }`.
