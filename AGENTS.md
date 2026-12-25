# Repository collaboration rules

- UI changes must include regenerated README screenshots and animations affected by the change.

## Commit discipline

- Before every commit, format changed files with Prettier and run `npm run lint`; fix all failures, including import ordering, before committing.
- After formatting and fixes, run `npm run format:check` and `git diff --check` before staging the final changes.

## Documentation discipline

- Keep `docs/usage.md` and `docs/development.md` concise, task-oriented guides for users and contributors respectively; link to technical details rather than embedding them.
- Keep valuable implementation details, contracts, and runtime guarantees in `docs/reference/`; avoid duplicating them across guides.
- Omit information readers can readily infer from context or standard conventions. Explain non-obvious behavior, including state transitions, persistence, limits, and recovery.
- Change the root `README.md` sparingly, only when needed for the project overview, quick start, or essential user-facing information. Prefer links to focused documentation.
- Update existing documentation when behavior changes; do not add documentation for every code change.

## Testing discipline

- Prefer a single test with a table-driven loop over `it.each`/`describe.each` for homogeneous input matrices, error mappings, or equivalent enum branches; keep per-iteration cleanup and isolation explicit, and reserve `.each` for cases needing distinct async lifecycles or mock topologies.
- Group closely related assertions and edge cases into cohesive behavior or workflow tests rather than splitting single assertions into separate `it` blocks.
- Avoid cross-layer duplication: cover full validation matrices at the owning lower layer (validator, parser, or service) and keep higher layers (HTTP, CLI, UI) to representative boundary checks.

## Session adapter boundaries

- Shared services treat native session IDs as opaque strings: rely on adapters to publish nonempty identities, and delegate management format validation to the owning adapter. Never impose Codex UUID formats, CLI arguments, or storage conventions on shared runtime or management code. Adapter preflight and execution must reuse the same native identity rules.
- Session operations are limited to a unified create/resume launch, archive, delete, and exit. Worktree, permission mode, model, and effort are launch options, not separate operations. Identity validation, directory resolution, and exit steps are supporting adapter contracts. Before adding a business capability, explicitly establish its abstraction boundary.
- Keep launch working directory separate from project association: creation defaults to the selected project directory and may explicitly use another working directory while retaining the selected project association; resume uses an available original working/project directory while retaining the original project association, including worktree sessions.
