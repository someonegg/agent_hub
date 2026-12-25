# Multi-node routing and TLS

A standalone Node serves `/api/v1`, `/uploads/...`, and optional [hosting](files-and-hosting.md#optional-hosting). Single-machine
mode also serves the Web UI. A Hub configured with `--node id=origin` serves
the UI and proxies requests to its Nodes. IDs are case-sensitive and use ASCII
letters, digits, and hyphens. Origins must be HTTP or HTTPS with no credentials,
query, fragment, or path beyond the root.

## Hub routes

| Hub route                                                    | Behavior                                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `GET /api/nodes`                                             | Lists Node IDs in configuration order.                                           |
| `/api/nodes/<id>/v1/…`                                       | Proxies `/api/v1/…`, including terminal WebSocket upgrades.                      |
| `/app/nodes/<id>/…`                                          | Serves the Node workspace (catalog and session reader).                          |
| `/nodes/<id>/web/…`                                          | Proxies `/web/…` and rewrites `/web/` redirects under `/nodes/<id>`.             |
| `/nodes/<id>/files/<uuid>`                                   | Proxies `/files/<uuid>` downloads and `?inline=1` previews with the Node's CSP.  |
| `/nodes/<id>/files/<uuid>/view`                              | Serves the preview page; status mirrors `HEAD /api/v1/files/<uuid>` on the Node. |
| `/nodes/<id>/diffs/<uuid>`                                   | Serves the diff viewer; status mirrors `HEAD /api/v1/diffs/<uuid>` on the Node.  |
| `/nodes/<id>/uploads/<sessionId>`                            | Serves the Node's upload history for a session.                                  |
| `/nodes/<id>/uploads/<sessionId>/<attachmentId>/view`        | Serves the Node's unified attachment preview page.                               |
| `/nodes/<id>/uploads/<sessionId>/<attachmentId>[/thumbnail]` | Proxies `/uploads/<sessionId>/<attachmentId>[/thumbnail]` with the Node's CSP.   |
| `/nodes/<id>/artifacts`                                      | Serves the Node's published Pages list.                                          |

The Hub root opens the first configured Node. Tabs restore each Node's last
workspace URL, drafts, and staged attachments during the current page load.
Operation IDs, tab-local navigation, and the default Agent are scoped per Node;
other browser preferences are shared.

The Hub streams HTTP bodies and WebSocket traffic without retrying writes.
Unknown Nodes return `404`, upstream connection failures `502`, and timeouts
`504`. A 35-second response-header deadline starts after forwarding the request
body (allowing the 25-second long poll), with a separate 35-second stream
inactivity limit; downstream disconnects cancel upstream requests.

Non-`GET`/`HEAD` proxied requests and WebSocket upgrades require any supplied
`Origin` to match the incoming protocol and `Host`. The Hub sends the Node's
`Host` upstream and strips `Origin`.

## TLS

Each mode supports the primary `--ssl*` listener and an optional loopback-by-default
HTTP listener via `--local-port` and `--local-host`. With `--ssl-ca`, the primary
listener requires client certificates for its pages, APIs, resources and upgrades.
For HTTPS and WSS upstreams, all Nodes share the Hub's optional
`--node-client-cert` / `--node-client-key` identity. The Hub verifies the Node's
certificate and hostname with Node.js trust roots and any `NODE_EXTRA_CA_CERTS`.
The Node verifies the Hub identity using the Node's own `--ssl-ca`.

Hosted pages run in the Hub origin with access to same-origin APIs across every
configured Node; keep snapshot asset links relative to the snapshot prefix.
