---
status: accepted
date: 2026-11-15
---

# Read conversations by ordinal

## Context and Problem Statement

Web's signed cursors, prefix indexes, event inspection, and lazy details duplicated
CLI conversation reading and required substantial consistency machinery.

## Considered Options

- Retain event inspection and parallel Web/CLI read protocols.
- Share ordinal conversation pages (chosen).
- Add history generations or content fingerprints to ordinal pages.

## Decision Outcome

Use one messages endpoint for Web and CLI, publishing conversation messages and
user-input requests/responses with contiguous ordinals starting at 1. Use
`after` for forward pages, `before` for earlier pages, and no cursor for the
latest page. Return `total` in both session detail and message responses.

State revisions describe public session and interaction state. Runtime parsing
for bindings and identity remains internal.

## Consequences

- Web and CLI share a bounded read protocol and compact conversation model.
- Rewrites keeping ordinals in range may leave loaded history stale until reload.

## Evidence and Scope

Reconstructed on the date above from legacy [0025](legacy-index.md#adr-0025).
The retired chain [0004](legacy-index.md#adr-0004),
[0006](legacy-index.md#adr-0006), and [0009](legacy-index.md#adr-0009)
explains the stronger continuity guarantee intentionally given up.
See [reader contracts](../reference/sessions.md#conversation-reads),
[incremental loading](0102-use-immutable-incremental-session-snapshots.md), and
[automatic updates](0107-use-bounded-polling-for-automatic-updates.md).
