# <img src="public/icons/icon-192.png" alt="" width="32" height="32" align="absmiddle"> Agent Hub

English | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

Agent Hub is a web hub for managing Codex, Claude Code, and Antigravity CLI (`agy`)
sessions on one machine or across multiple nodes.
Browse sessions by project, follow responses in near real time, and keep
working from desktop or mobile.

![Switch nodes and work in an Agent Hub session](docs/images/ahub-intro.gif)

<details>
<summary>Mobile screenshots</summary>

<img src="docs/images/ahub-mobile-catalog.png" alt="Mobile project navigation" width="260">
<img src="docs/images/ahub-mobile-reader.png" alt="Mobile conversation with an answered User input question, options, and selected answer" width="260">
<img src="docs/images/ahub-mobile-composer.png" alt="Mobile message input with image attachment preview and send controls" width="260">

</details>

## Quick start

Runtime requirements:

- macOS or Linux with Node.js >=22.13 and npm
- At least one locally configured CLI from the list above
- tmux for creating, resuming, and interacting with sessions

Hub reads `~/.codex` and `~/.claude` by default.
It also detects `agy` when `~/.gemini/antigravity-cli` exists and displays sessions
created through Hub. See [Agent configuration](docs/usage.md#multiple-agents).

Install globally and start Hub:

```sh
npm install -g @someonegg/agent-hub
agent-hub
```

Open <http://127.0.0.1:4173>. Use **Settings → Language** at the bottom of the
sidebar to switch between English (the default), 简体中文, and 繁體中文. The
browser saves your choice. Press `Ctrl-C` to stop the server.
For agent configuration, ports, and optional page/diff hosting, see
[Usage](docs/usage.md).

To upgrade, run `npm install -g @someonegg/agent-hub@latest` again.
For running from source, see [Development](docs/development.md).

## Multi-node mode

Run `agent-hub --node-only` on each machine that runs a supported CLI.
Start the Hub with one `--node id=origin` option per node. Switch nodes using the
tabs at the top of the web interface.

See [multi-node setup](docs/usage.md#use-multiple-nodes) for commands and network
configuration.

## Features

- **Unified multi-agent view** — Browse Codex, Claude Code, and `agy` sessions by project
  across one or more machines, on desktop or mobile.
- **Readable live conversations** — Follow streaming updates alongside history,
  with Markdown, code, tables, math, plans, and interactive prompts.
- **Full session lifecycle** — Start new sessions (with optional git worktrees),
  resume exited ones, interrupt runs, and archive or delete history.
- **Live interaction & uploads** — Send prompts, respond to questions,
  and attach images or files directly from the session page.

## Built-in skills

Agent Hub bundles three skills powered by `ahub-cli`:

- **[`ahub-link`](skills/ahub-link)** — Turn agent-generated pages, files, and diffs into shareable
  links you can open straight on your phone
  ([hosting setup](docs/usage.md#publish-pages-files-and-diffs)).
- **[`ahub-ctrl`](skills/ahub-ctrl)** — Let agents discover, inspect, and
  interact with each other's sessions.
- **[`ahub-task`](skills/ahub-task)** — Orchestrate a task across multiple sessions
  so agents work together like a small team.

Run `ahub-cli skill path <name>` to locate a bundled skill, or use `ahub-cli session`
directly in scripts (`--json` for structured output).
See [session CLI usage](docs/usage.md#session-commands).

## Session interaction

Send prompts, answer questions, and control active runs from the session page,
or attach media by taking photos, recording audio, pasting images, or dropping files to preview and send.
See [file uploads](docs/usage.md#file-uploads) for storage, cleanup, and file limits,
and [session interaction](docs/usage.md#send-prompts-and-files)
for keyboard shortcuts, on-screen controls, interruption, and session handoff.

<details>
<summary>Show session interaction screenshot</summary>

<img src="docs/images/ahub-session-interaction.png" alt="Session conversation with answered User input, on-screen controls, and message input" width="900">

</details>

## Security

Agent Hub reads session history and controls connected CLI sessions through
tmux on the machine where they run. The configured CLI handles model access,
authentication, and credentials.

The server binds to loopback by default. Interaction and management are enabled
without application authentication. Before exposing it to a network, add
authentication, such as the built-in mTLS option, and restrict access. See the
[security guidance](docs/usage.md#access-from-other-devices).

## Documentation

- [Usage and configuration](docs/usage.md)
- [Technical reference](docs/reference/README.md)
- [Development and screenshots](docs/development.md)
- [Architecture decisions](docs/adr/README.md)

Community: [LINUX DO](https://linux.do/)
