# Web client

## Browser state

`ahub.preferences.v1` localStorage synchronizes same-origin preferences
(`ahub.preferences.v1.node.<id>` stores per-Node `defaultAgent`);
`ahub.browser-state.v1` sessionStorage holds tab-local browsing, and
`ahub.operation.<scope>` (or `ahub.operation.<scope>.node.<id>`) holds
sessionStorage recovery markers. Recovery and drafts have independent
lifecycles. Storage failures preserve in-memory behavior.

## Requests and recovery

Sorting uses best-effort `updatedAt`, retaining newer catalog/reader timestamps
in memory. Projects follow their latest visible session; IDs break ties and
invalid times sort last.

Each tab uses one [catalog long poll](sessions.md#catalog) to watch the
catalog and the open session, including archived sessions. If the session goes
missing, the tab keeps polling the catalog and stops watching that session until
the user navigates away. Successful resume, exit, or archive refreshes the catalog.

The reader loads up to 500 messages per request and runs one range request at
a time. At the end of history, it fetches new messages as the watch reports them.
The viewport follows new messages when the user is near the bottom. Switching
sessions, hiding the tab, or unmounting the reader cancels active range requests.

The reader clears cached messages and restarts from `after=0` once if the watch
reports a total below the ordinal captured when polling began, a range expected
to contain messages is empty, or the server returns `ordinal_out_of_range`.

Message snapshots share a 32 MiB LRU cache across Nodes. Opening a cached session
or writing a snapshot promotes it. Oversized snapshots stay in the open reader.
Reading positions restore within loaded messages and clear when a session is
deleted or reported missing.

Management polls one second after query completion. Hidden pages pause reads
while submitted writes continue. Closing the creation dialog or switching
Nodes ends client tracking of creation. The server may still complete a
submitted launch. Retrying a failed submission with the same parameters while
the dialog stays open reuses the request ID. Other operations recover stored IDs
after reload. Terminal results and `404` clear recovery markers. See
[server-side tracking and recovery](session-management.md#tracking-and-recovery).

## Interface localization

`ahub.preferences.v1.language` selects `en` (default), `zh-CN`, or `zh-TW` (Taiwan).
Invalid/missing values use English. Language changes do not reset operations,
drafts, or conversations. Locale affects presentation only; API values,
identities, native diagnostics, conversation/terminal text, paths, and commands
remain unchanged.

[Client i18n](../../src/client/i18n/) owns catalogs, interpolation, and formatters.
English defines keys/parameters; Chinese catalogs must match. Missing/empty
translations fall back to English. New languages require catalog registration and
validation tests; no runtime fetch or browser-language detection exists.
Notifications retain keys until rendering; structured API errors use codes,
never English-message matching.
