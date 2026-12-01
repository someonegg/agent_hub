---
status: accepted
date: 2026-11-29
---

# Scope the session workspace to /app/

## Context and Problem Statement

The browser and installed PWA need a common entry that keeps the project
catalog and session reader in the same workspace. Upload history is an
occasional attachment-management task. File previews, diffs, published pages,
and the published Pages list can also be viewed separately from a session.

## Decision Outcome

Use `/app/` as the browser entry and the PWA start URL and scope. This
shared boundary covers the project catalog, node selection, and session
reader. Multi-node workspaces use `/app/nodes/<id>/`. Keep the manifest ID at
`/` to preserve installation identity.

Keep independently viewable or shareable content and its browsing entry points
outside the workspace. Preserve their URLs and node prefixes, and open links
from the workspace in new tabs. Session information opens upload history at
`/uploads/<sessionId>` or `/nodes/<id>/uploads/<sessionId>` in a new tab.
Attachment management leaves the original session and its draft in place.

## Consequences

- The former root entry points redirect to `/app/`. The previous session,
  upload-history, and node-home paths return `404`.
- Launch after installation or update, and return from out-of-scope content,
  depend on platform behavior.
