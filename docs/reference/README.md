# Technical reference

- [Sessions](sessions.md) covers sources, identity, agent routing, caching, the catalog, and conversation reads.
- [Session JSONL processing](session-jsonl.md) covers decoding, truncation, diagnostics, and adapter-specific filtering.
- [Session interaction](session-interaction.md) covers pane ownership, project and task association, tmux input, and Terminal Preview.
- [Session management](session-management.md) covers asynchronous operations, launch and exit, history management, runtime CLI compatibility, and recovery.
- [Session CLI](session-cli.md) covers output, timeouts, continuous inspection, and input.
- [Files and hosting](files-and-hosting.md) covers uploads, static pages, hosted files, and temporary diffs.
- [Web client](web-client.md) covers browser storage, requests, recovery, and localization.
- [Multi-node routing and TLS](multi-node.md) covers Hub routes, proxy behavior, and TLS.

See the [usage guide](../usage.md) for workflows and the [development guide](../development.md)
for contributor setup. The [architecture decisions](../adr/README.md) record
design rationale. The [API type definitions](../../src/shared/api-contract.ts)
describe request and response shapes.
