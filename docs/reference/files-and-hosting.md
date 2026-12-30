# Files and hosting

## File uploads

| Endpoint                                                    | Contract                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| `POST /api/v1/sessions/:id/uploads?filename=<encoded name>` | ≤20 MiB, existing session required. `&source=recording` requests remux    |
| `GET /api/v1/sessions/:id/uploads`                          | `{ items }`, newest first, unpaginated                                    |
| `GET /api/v1/sessions/:id/uploads/:attachmentId`            | Unified file preview metadata and UTF-8 text content (`≤1 MiB`); or `404` |
| `DELETE /api/v1/sessions/:id/uploads/:attachmentId`         | Delete content/registration; idempotent                                   |
| `GET` / `HEAD /uploads/:id/:attachmentId`                   | Forced download by default; `?inline=1` serves previewable media and PDF  |
| `GET` / `HEAD /uploads/:id/:attachmentId/thumbnail`         | Cached WebP thumbnail; unavailable returns `404`                          |
| `GET /uploads/:id`                                          | Upload history page                                                       |
| `GET /uploads/:id/:attachmentId/view`                       | Unified file preview page (shared with `/files/:id/view`)                 |

Upload returns `201` with `path`, `id`, `sessionId`, `filename`, `size`, `type`,
and `uploadedAt`; unique paths prevent overwrites. Oversize is `413`, storage
failure `500`. Mutations reject cross-origin requests. Content/deletion are
session-scoped; non-preview types (including HTML/SVG) download even with
`?inline=1`. Originals and thumbnails use `nosniff` and sandbox CSP (except
inline PDF). Downloads use `private, no-store`. Inline previews and thumbnails
use `private, max-age=86400` with strong and weak ETags, respectively. Inline
preview `GET` supports a single byte range.

Thumbnails for PNG, JPEG, GIF, WebP, and AVIF are static, auto-oriented WebP
images up to 360 × 280 without enlargement, with a 40-million-pixel input limit.
BMP skips thumbnail generation. Generation runs in the background without
delaying or failing uploads, or on demand for older uploads. Unavailable
thumbnails, including decode failures, return `404`. History loads thumbnails
lazily and never downloads originals automatically.

Storage is `<home-dir>/uploads/<Hub session ID>/` with absolute content paths and
atomic metadata replacement. HTTP/storage validate Hub IDs, UUID-v4 attachment IDs,
metadata identity, and direct filenames/extensions. Reads/deletion/recovery reject
corrupt metadata and symlink escapes using real locations. Invalid IDs return `400`;
missing files retain not-found/idempotent-delete semantics.

Deletion tombstones metadata before content removal, retrying failed cleanup on
delete/startup. Startup clears interrupted uploads and orphan thumbnails without
blocking service. Confirmed session deletion schedules cleanup; exit, archive,
and unconfirmed deletion retain uploads.

Attachment messages prepend absolute paths as 1-based ordered Markdown list items
(`1. <path> (upload: "<filename>", <mime>)`), separated from optional text by a
blank line; formatted lines count toward message limits. Direct voice
instructions from the toolbar instead use a single-line prompt referencing the
uploaded audio path in backticks (after any numbered attachment lines separated
by a blank line). Removing draft attachments retains stored files. See
[Usage](../usage.md#file-uploads).

## Optional hosting

`--hosting` enables adapter-independent storage/endpoints;
`GET /api/v1/capabilities` reports `{ hosting: boolean }`. Disabled hosting creates
no storage and resource routes return `404`. Offline CLI uses `--home-dir`/`--json`;
HTTP resources inherit configured HTTPS/mTLS/proxy authentication.

Malformed URLs/encodings return `400`, missing resources `404`, unexpected
storage/metadata/deletion errors `500 internal_error` with `requestId`. Logs
correlate method/path/error without bodies; post-header failures terminate responses.
Publish and delete share a file lock with stale-PID recovery. Session Markdown
accepts canonical `/web/<id>/`, `/files/<uuid>/view`, and `/diffs/<uuid>` links.

### Web pages

| Endpoint                       | Contract                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| `GET /api/v1/artifacts`        | Rescan projects: `{ projects: [{ directory, artifacts }] }`; skip/diagnose invalid metadata       |
| `DELETE /api/v1/artifacts/:id` | Remove all snapshots                                                                              |
| `/web/:id/`                    | `302` to `/web/:id/:snapshotId/`                                                                  |
| `/web/:id/:snapshotId/…`       | GET/HEAD files or directory `index.html`; no listing, traversal, metadata access, or SPA fallback |

Canonical project `realpath` plus name determines identity, independent of
agents/sessions. Default name is the resolved source basename; updates retain
titles unless `--title` is supplied. Republishing retains history; moving projects
changes association. Random 32-character lowercase hex IDs identify artifacts and
snapshots. Storage is `<hosting>/artifacts/<id>/artifact.json` plus
`snapshots/<snapshot-id>/`; metadata records identity, title, project/source,
current snapshot, timestamps, and relative URL, without session/server identity.

Publication accepts regular files/directories; rejects nested symlinks, special
files, and hosting overlap. Snapshot rename precedes atomic metadata replacement,
preserving prior metadata on failure. All snapshots persist until artifact deletion,
including interrupted/unreferenced ones; no expiry/history management exists.

Serving reads disk metadata, so offline changes are visible. Responses use
`private, no-store`; redirects preserve queries and root-relative assets are not
rewritten. Pages execute trusted same-origin code with Hub authority, without the
Hub UI's restrictive CSP; external resources require connectivity/provider permission.

### Hosted files

| Endpoint                           | Contract                                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET` / `HEAD /files/:uuid`        | Forced download by default (`application/octet-stream`, `attachment`); `?inline=1` serves supported images, audio, video, and PDF inline |
| `GET` / `HEAD /files/:uuid/view`   | Hub SPA preview page                                                                                                                     |
| `GET` / `HEAD /api/v1/files/:uuid` | `GET` returns metadata and UTF-8 `content` for Markdown, JSON and text previews (`null` otherwise); `HEAD` checks availability           |

Each `file publish <file>` atomically creates `<hosting>/files/<UUID-v4>/` under
the shared lock, copying a regular file to `content` and writing `metadata.json`
(`id`, `filename`, `title`, `size`, `preview`, `createdAt`, `url`, `downloadUrl`).
Directories, special files, and hosting overlap are rejected; damaged metadata is
diagnosed/treated as missing. Files have no project association or HTTP list
endpoint; manage them with `file list` and `file delete`.

CLI output uses the preview page as `url` and `/files/<uuid>` as `downloadUrl`.
Publication records the `preview` kind by filename extension. Republish an existing file to apply newly supported preview types.

| Preview kind | Extensions                                                                        |
| ------------ | --------------------------------------------------------------------------------- |
| `markdown`   | `.md`, `.markdown`                                                                |
| `json`       | `.json`                                                                           |
| `text`       | `.txt`, `.log`, `.csv`, `.tsv`, `.yaml`, `.yml`, `.toml`, `.ini`, `.cfg`, `.conf` |
| `audio`      | `.mp3`, `.wav`, `.ogg`, `.m4a`, `.aac`, `.flac`, `.opus`, `.weba`                 |
| `video`      | `.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`                                           |
| `image`      | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`                         |
| `pdf`        | `.pdf`                                                                            |

Text previews require valid UTF-8, at most 1 MiB, and no NUL bytes. Files without
a preview use `preview: null`. The preview page navigates to the inline URL
when the recorded preview kind is `pdf`.

Inline file `GET` supports a single byte range. Inline files use
`private, max-age=86400` and have a strong ETag. Downloads, metadata APIs, and
preview pages use `private, no-store`. All file streams use `nosniff` and
`X-Frame-Options: DENY`. The `sandbox` CSP applies to downloads and inline
images/audio/video. Native PDF viewers require its omission.

### Temporary diffs

Each `diff publish <file>` atomically creates `<hosting>/diffs/<UUID-v4>/` under
the shared lock, containing `raw.diff` and `metadata.json` (identity, title,
creation time, URL). CLI list reads metadata; delete is idempotent and preserves
the source. Diffs have no project/session association or HTTP list endpoint.
Damaged metadata is diagnosed/treated as missing; other filesystem errors propagate.

`/diffs/<uuid>` serves the HTML viewer with the Hub CSP and renders diff content
as text. `GET /api/v1/diffs/:uuid` returns metadata and `raw` as JSON. `HEAD`
checks existence without reading the raw diff, and `DELETE` returns `204`.
Missing diffs return `404` from the API; disabled hosting returns `404`. Responses use `private, no-store`.
The viewer supports Git unified diffs, renames, modes, binary markers, and C-quoted
paths; unsupported/incomplete input warns and retains raw-text access.
