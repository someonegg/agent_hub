# Usage and configuration

English | [简体中文](usage.zh-CN.md) | [繁體中文](usage.zh-TW.md)

## Start the hub

```sh
agent-hub
```

Open <http://127.0.0.1:4173> or the URL printed by the server. Press `Ctrl-C`
to stop the server. Installation and requirements are in the [README](../README.md#quick-start).

By default, Hub reads Codex (`~/.codex`) and Claude Code (`~/.claude`) sessions,
plus Antigravity CLI (`~/.gemini/antigravity-cli`) when present, and listens only on
this machine. For another device, configure
[remote access](#access-from-other-devices) first. To manage sessions on multiple
machines from one Hub, see [Use multiple nodes](#use-multiple-nodes).

## Read conversations

Messages load from the beginning as you scroll and update automatically at the
end. Toggle **Show archived sessions** in the sidebar to browse read-only
archived sessions.

Once a scrollable conversation has at least two loaded turns, use the list
button beside the scroll arrow to jump to a loaded turn. Consecutive user
messages count as one turn. Scroll down in the conversation to load more.

## Create and manage sessions

Use **+** to start a session (choose **Other directory…** to enter an existing
absolute path on the Hub server) with an [Agent](#multiple-agents) and optional
launch settings:

- **Worktree:** start in a separate Git worktree for isolated changes.
- **Permission mode:** **Default** uses native configuration; **Auto** uses native automatic approval; **YOLO** skips approval prompts and also disables the Codex sandbox.

If you close the creation dialog or switch nodes, refresh the session list
before retrying. The server may still create the session.

Open **…** next to **Session information** for these actions.

- **Archive session:** after confirmation, stop execution and move the session to the archived list (archived sessions cannot be resumed).
- **Delete session:** permanently remove session history after confirmation.
- **Handoff binding:** after an agent switches sessions in the same terminal (for example, via `/clear`, `/resume`, or plan execution), use the old session’s menu to transfer the pane binding. Unsent drafts stay with the old session.
- **Exit session:** stop its connected terminal and retain history.
- **Resume session:** continue an exited session using its original Agent and directory; ensure any external process has exited first.

Creating and resuming use tmux. If login or permission confirmation blocks startup,
use **Session information → Tmux access** or the displayed attach command to finish in a terminal.
Do not rename Hub's tmux sessions or change their window/pane structure.
See [tmux requirements](reference/session-interaction.md#tmux-interaction) for details.

## Send prompts and files

A green **Live** badge indicates a connected terminal. Open **Input** to write a
prompt. By default, **Shift+Enter** sends and **Enter** inserts a newline.
**Enter to send** in [Settings](#browser-settings) reverses these shortcuts.

Expand **Terminal** to inspect the CLI or interrupt the current operation.
**Working** and **Idle** reflect terminal output, not task completion.

Sent prompts appear as **Pending** until conversation messages update; pure slash
commands skip this preview. Draft text and attachment selections survive session
navigation but reset on page refresh.

### File uploads

Attach files with the **+** button (**Attach files**), by pasting images, or by
dropping files (multiple files; no folders; up to **20 MiB** each).

Use **Record audio** in the attachment menu to add a recording to the draft, or
the toolbar microphone to send a voice instruction with pending attachments even
when the composer is collapsed; unsent text stays in the composer.

Open **Session information → Upload history** to preview, download, or delete
uploaded files (including unsent uploads).

When sending attachments, Hub prepends their absolute server paths to the prompt
from `uploads/` under the [Hub data root](#configure-the-server), which must be
accessible to the agent. Deleting a session triggers background cleanup; archive
and exit retain uploads. See the [upload reference](reference/files-and-hosting.md#file-uploads)
or [preview upload history](images/ahub-uploads.png).

## Browser settings

**Settings** stores language, theme, default Agent, Worktree, permission mode,
and **Enter to send** preferences in the current browser. Permission mode
defaults also apply to resume. Enable **Show model options** to reveal the model
and reasoning effort fields in both Create and Resume. Language settings do not
translate conversation or terminal content.

## Use the CLI

`agent-hub` starts the server; `ahub-cli` manages sessions and published resources.
Use `ahub-cli --help` for available commands. Add `--json` for structured command results.

### Session commands

Start Hub first, then run commands in another terminal:

```sh
ahub-cli project list
ahub-cli agent list
ahub-cli session list --project /path/to/project
ahub-cli session create --project /path/to/project
ahub-cli session send <id> --message "Explain the failing tests"
ahub-cli session inspect <id>
ahub-cli session inspect <id> --follow
```

Pass a Hub ID returned by `list` or `create`. `list` excludes archived sessions
unless `--all` is given; `inspect` paginates with `--after <ordinal>` or
`--before <ordinal>`, and `--follow` keeps observing until `Ctrl+C` (it does not
stop when a task finishes).

`create` supports `--agent`, `--cwd` (keeps project association), `--worktree`,
`--task`, `--permission-mode <default|auto|yolo>` (or `--yolo`), `--model <name>`,
and `--effort <low|medium|high|xhigh|max>`. `resume` retains the original Agent
and accepts permission mode, model, and effort flags.

`send` and `keys` require a connected, idle terminal by default. `--force` skips
the idle check and allows `send` messages starting with `/`. Use `keys <id> clearInput`
to clear pending CLI input. `send` runs it before pasting.

Use `terminal`, `interrupt`, `handoff`, `exit`, `archive`, and `delete` to inspect and manage
sessions. Run `ahub-cli session --help` for all options.

Commands connect to `http://127.0.0.1:4173` by default. Set `AGENT_HUB_URL` or
pass `--url` to change it; in [multi-node setups](#use-multiple-nodes), point to
a Node's origin directly rather than the multi-node Hub. Use `--timeout <seconds>`
to adjust timeouts, and `NODE_EXTRA_CA_CERTS=/absolute/path/to/ca.pem` for a
private CA.

Successful sending does not mean task completion. After a timeout or exit code `2`
(unknown write result), check `list`, `inspect`, or `terminal` before retrying.
Stopping the client does not cancel a submitted operation, and lifecycle commands
(including `delete`) run without a confirmation prompt. See the
[CLI reference](reference/session-cli.md) for result and timeout contracts.

## Publish pages, files, and diffs

Publish locally on the machine serving the files, even when the server is stopped.
Enable `--hosting` there. On a single machine, open the returned path on Hub.
With [multiple nodes](reference/multi-node.md#hub-routes), publish on the target Node
and prefix the path with `/nodes/<id>` when opening it on Hub, e.g. `/nodes/Mac/files/<uuid>/view`.

Storage defaults to `~/.agent-hub/hosting`. If using a custom data root, pass the
same `--home-dir /path` to both the commands and server.

### Publish a page

Publish a built directory containing `index.html`:

```sh
ahub-cli page publish ./demo --project /path/to/project --name demo --title "Design comparison"
```

Use relative asset paths. Hosted pages run as trusted code on the same origin as
Hub, so publish only content you trust. Republish with the same project and name
to update in place while keeping the URL (`--name` defaults to the source
directory name; for worktrees, pass the original project to `--project`).

Manage published pages in **Pages** (`/artifacts`), or via
`ahub-cli page list` / `page delete <id>`. See the
[hosting reference](reference/files-and-hosting.md#optional-hosting) for details.

### Share a file

Publish any regular file (such as `.zip`, `.pdf`, media, or short text documents):

```sh
ahub-cli file publish ./dist/release.zip --title "Release archive"
ahub-cli file publish ./notes.md --title "Release notes"
```

Pass `--filename <name>` to override the download filename. Published files
return a `/files/<uuid>/view` preview page: short UTF-8 text files (`.md`,
`.json`, `.txt`, etc. up to 1 MiB), common images, audio/video files, and PDFs render
inline. All other files show a download page. Manage files with
`ahub-cli file list` and `ahub-cli file delete <uuid>`. See the
[hosted files reference](reference/files-and-hosting.md#hosted-files) for details.

### Share a diff

Generate a diff file, then publish it:

```sh
git diff HEAD > /tmp/review.diff
ahub-cli diff publish /tmp/review.diff --title "Review changes"
```

Diffs do not expire: manage them with
`ahub-cli diff list` and `ahub-cli diff delete <uuid>`. See the
[diff reference](reference/files-and-hosting.md#temporary-diffs) and
[desktop](images/ahub-diff.png) / [mobile](images/ahub-diff-mobile.png) previews.

### Publish with an agent

Install the bundled [`ahub-link` skill](../skills/ahub-link) and request it
by name. Run `ahub-cli skill path ahub-link` to locate it.

## Configure the server

Pass options at startup and restart after changing them. Use `agent-hub --help`
for the full list.

| Option                          | Default        | Purpose                                                                |
| ------------------------------- | -------------- | ---------------------------------------------------------------------- |
| `--port <port>`                 | `4173`         | Listen port; `0` selects a free port                                   |
| `--home-dir <path>`             | `~/.agent-hub` | Hub data root                                                          |
| `--hosting`                     | Disabled       | Serve published pages, files, and diffs                                |
| `--tmux-socket <path>`          | tmux default   | Use a custom tmux socket                                               |
| `--trust-workspace-for-session` | Disabled       | Override Codex and agy workspace trust for each local Create or Resume |

### Multiple agents

You can configure multiple Codex or Claude Code configuration directories, each with a unique nickname.
Each directory contains `sessions/` for Codex or `projects/` for Claude Code. Antigravity CLI (`agy`)
is added automatically when `~/.gemini/antigravity-cli` exists, or explicitly with
`--agy-agent agy` (one only; only Agent Hub-created sessions are shown):

```sh
agent-hub \
  --codex-agent 'work=~/.codex-work' \
  --claude-agent 'claude=~/.claude' \
  --agy-agent agy
```

Repeat or combine these options as needed. Explicit agents replace **all**
defaults; the first is the default for creation. For web creation, an active
sidebar Agent filter or default Agent preference takes priority over the first
Agent. See [Agent routing](reference/sessions.md#agent-identity-and-routing)
for exact rules.

Override an agent's executable with `--agent-command 'nickname=executable'`,
for example `--agent-command 'work=/opt/bin/codex'`. See `agent-hub --help` for details.

## Access from other devices

Hub has no application login. Anyone who can access it can read conversations,
send input, and manage sessions. Keep the default `127.0.0.1` listener unless you
configure authenticated, restricted access through a reverse proxy or mutual TLS (mTLS).

For built-in mTLS:

```sh
agent-hub \
  --host 0.0.0.0 \
  --ssl \
  --ssl-cert /path/to/server-fullchain.pem \
  --ssl-key /path/to/server-key.pem \
  --ssl-ca /path/to/client-ca.pem
```

Install a client certificate and private key on each device, and ensure it trusts
the server certificate. Without `--ssl-ca`, HTTPS encrypts traffic but does not
authenticate clients. Restart after replacing certificates or keys.

To let the local CLI connect without a client certificate, also start the server
with `--local-port 4174`, then use:

```sh
ahub-cli session list --url http://127.0.0.1:4174
```

This additional HTTP listener is disabled by default and binds to `127.0.0.1`;
use `--local-host <host>` to change its listen address.
Other local users and processes can access it; do not forward external proxy traffic to it.

## Use multiple nodes

Install the same Agent Hub release on each machine. Start each Node with
`agent-hub --node-only` and enable `--hosting` on Nodes that serve published
content.

In this LAN example, the nodes listen on their respective LAN addresses.

```sh
# Mac
agent-hub --node-only --host 192.168.1.10 --port 4174

# Linux
agent-hub --node-only --host 192.168.1.11 --port 4174
```

Run this on the Hub machine:

```sh
agent-hub --node Mac=http://192.168.1.10:4174 --node Linux=http://192.168.1.11:4174
```

Add one `--node id=origin` per Node in display order. The Hub opens the first
Node. Run copied tmux commands on the selected Node. For `ahub-cli session`,
`project`, or `agent` commands, pass a Node's origin with `--url` or
`AGENT_HUB_URL` rather than the multi-node Hub address.

Replace the example IPs with addresses the Hub can reach.
For HTTPS, see
[Node TLS configuration](reference/multi-node.md#tls).

## Troubleshooting

- **No sessions:** check that each configured Agent contains `sessions/` (Codex)
  or `projects/` (Claude). Check the server output for unreadable or skipped files.
- **Port in use:** choose another port, such as `agent-hub --port 4180`.
- **Cannot send input:** complete CLI prompts via **Session information → Tmux access**, wait if busy,
  or use **… → Resume session** if available. Archived sessions are read-only; session logs
  alone do not provide a live terminal connection.
- **Create/resume status unclear:** inspect tmux and refresh the session list before
  retrying to avoid duplicates. Closing the page does not stop an operation;
  restarting the server loses its progress tracking.
- **Upload interrupted:** check that the session is connected and retry.

For operation timeouts and uncertain results, see
[management tracking and recovery](reference/session-management.md#tracking-and-recovery).

## Uninstall

Stop the server, then run:

```sh
npm uninstall -g @someonegg/agent-hub
```

Sessions, worktrees, running tmux sessions,
uploads, and hosted snapshots remain; clean them up separately as needed.
