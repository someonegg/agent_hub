# Web client

## Browser state

`ahub.preferences.v1` localStorage synchronizes same-origin preferences;
`ahub.browser-state.v1` sessionStorage holds tab-local browsing. Recovery and drafts
have independent lifecycles. Storage failures preserve in-memory behavior.

## Requests and recovery

Sorting uses best-effort `updatedAt`, retaining newer catalog/reader timestamps
in memory. Projects follow their latest visible session; IDs break ties and
invalid times sort last.

The reader starts at `after=0`, loading up to 300 items per page. History and
tail waiting share one request slot; unarchived sessions tail at EOF. Session
changes, hiding, or unmount cancel reads. Loaded messages are cached in memory
with a 32 MiB LRU budget; reading positions are kept in memory per Node and
cleared on deletion or `404`, restoring within loaded items without auto-paging.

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
