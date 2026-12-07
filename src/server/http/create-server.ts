import { readFileSync, realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import {
  createServer as createHttpServer,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Server as NetServer } from "node:net";
import { resolve, sep } from "node:path";

import { NODE_ID_PATTERN } from "../../shared/node-id.js";
import {
  ARTIFACTS_PATH,
  isWorkspaceEntryAlias,
  parseDiffPagePath,
  parseFileViewPath,
  parseNodeWorkspaceAlias,
  parseUploadsPath,
  parseWorkspacePath,
  WORKSPACE_HOME,
} from "../../shared/workspace-path.js";
import { LOOPBACK_HOST, type ServerConfig } from "../config.js";
import { DiffStore } from "../hosting/diff-store.js";
import { FileStore } from "../hosting/file-store.js";
import { hostingRoutes } from "../hosting/routes.js";
import { UploadStore } from "../uploads/store.js";
import { sendCompressedBuffer, sendCompressedFile } from "./compression.js";
import { mimeTypeForPath } from "./mime-types.js";
import {
  decodePath,
  isMissingFile,
  MalformedRequestError,
  reportRequestError,
  requestUrl,
} from "./request-errors.js";
import { type ApiRouter, type ApiRouterOptions, emptyApiRouter, sendJson } from "./router.js";
import { applyResponsePolicy, type ResponsePolicy } from "./security.js";
import type { ServerUpgradeHandler } from "./terminal-preview-websocket.js";
import { createUploadContentRoutes } from "./upload-routes.js";

const CACHEABLE_APP_IMAGE =
  /^(?:favicon\.(?:ico|svg)|apple-touch-icon\.png|(?:icons|startup)\/[^/]+\.png)$/;

const NODE_PAGE_PATH = new RegExp(`^/nodes/(${NODE_ID_PATTERN})(/.*)?$`);

type ServerOptions = ApiRouterOptions & {
  diffPageStatus?: (nodeId: string, diffId: string, signal: AbortSignal) => Promise<number>;
  filePreviewStatus?: (nodeId: string, fileId: string, signal: AbortSignal) => Promise<number>;
  uploads?: UploadStore;
};

function sendText(
  response: ServerResponse,
  status: number,
  message: string,
  headOnly: boolean,
  contentType = "text/plain; charset=utf-8",
  policy: ResponsePolicy = { kind: "api" },
): void {
  response.statusCode = status;
  applyResponsePolicy(response, policy);
  sendCompressedBuffer(response, message, contentType, headOnly);
}

function sendRedirect(response: ServerResponse, location: string): void {
  response.statusCode = 302;
  applyResponsePolicy(response, { kind: "api" });
  response.setHeader("Location", location);
  response.end();
}

async function serveFile(
  response: ServerResponse,
  filePath: string,
  headOnly: boolean,
  status: number,
  policy: ResponsePolicy,
  onStreamError: (error: unknown) => void,
): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    response.statusCode = status;
    applyResponsePolicy(response, policy);
    if (status === 200 && policy.kind === "static-asset" && policy.cache === "publicImage") {
      // Use a weak validator shared by the compressed and uncompressed representations.
      const tag = `"${info.size}-${info.mtimeMs}-${info.ctimeMs}"`;
      response.setHeader("ETag", `W/${tag}`);
      const condition = response.req.headers["if-none-match"];
      if (
        condition?.trim() === "*" ||
        condition?.split(",").some((value) => value.trim().replace(/^W\//, "") === tag)
      ) {
        response.statusCode = 304;
      }
    }
    sendCompressedFile(
      response,
      filePath,
      info.size,
      mimeTypeForPath(filePath),
      headOnly || response.statusCode === 304,
      onStreamError,
    );
    return true;
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    return false;
  }
}

export function createServer(
  config: ServerConfig,
  apiRouter: ApiRouter = emptyApiRouter,
  closeServices: () => void = () => {},
  upgrades?: ServerUpgradeHandler,
  options: ServerOptions = {},
) {
  const standalone = config.mode?.kind === "node";
  const hub = config.mode?.kind === "hub" ? config.mode : undefined;
  const clientRoot = standalone ? "" : realpathSync(config.clientDirectory);
  const hosting = hostingRoutes(config.hostingDirectory, options);
  const uploadStore =
    options.uploads ??
    (config.uploadDirectory ? new UploadStore(config.uploadDirectory) : undefined);
  const uploadContent = uploadStore ? createUploadContentRoutes(uploadStore, options) : undefined;
  const diffs = config.hostingDirectory ? new DiffStore(config.hostingDirectory) : undefined;
  const files = config.hostingDirectory ? new FileStore(config.hostingDirectory) : undefined;
  const clientRootPrefix = `${clientRoot}${sep}`;
  const requestListener: RequestListener = async (request, response) => {
    const headOnly = request.method === "HEAD";

    try {
      if (!hub && (await hosting(request, response))) return;
      if (!hub && uploadContent && (await uploadContent(request, response))) return;
      if (await apiRouter(request, response)) return;
      if (standalone) {
        sendText(response, 404, "Not found", headOnly);
        return;
      }
      if (request.method !== "GET" && !headOnly) {
        response.setHeader("Allow", "GET, HEAD");
        sendJson(response, 405, {
          error: { code: "method_not_allowed", message: "Method is not allowed for this resource" },
        });
        return;
      }
      const { pathname, search } = requestUrl(request);
      if (isWorkspaceEntryAlias(pathname)) {
        sendRedirect(response, WORKSPACE_HOME + search);
        return;
      }
      const nodeAlias = hub ? parseNodeWorkspaceAlias(pathname) : null;
      const workspace = parseWorkspacePath(pathname);
      const nodePage = hub ? NODE_PAGE_PATH.exec(pathname) : null;
      const node = nodeAlias ?? workspace?.node ?? nodePage?.[1];
      if (hub && node && !hub.nodes.some(({ id }) => id === node)) {
        sendText(response, 404, "Not found", headOnly);
        return;
      }
      if (nodeAlias) {
        sendRedirect(response, `${WORKSPACE_HOME}nodes/${nodeAlias}/${search}`);
        return;
      }
      const decodedPath = decodePath(nodePage ? (nodePage[2] ?? "/") : pathname);
      const diffId = parseDiffPagePath(decodedPath);
      const fileViewId = parseFileViewPath(decodedPath);
      const hostingPage = decodedPath === ARTIFACTS_PATH || diffId !== null || fileViewId !== null;
      const workspacePage =
        workspace &&
        (hub ? workspace.node !== undefined || pathname === WORKSPACE_HOME : !workspace.node);
      const uploads = parseUploadsPath(pathname);
      const uploadsPage = uploads && (hub ? uploads.node !== undefined : !uploads.node);
      const appPage =
        workspacePage || uploadsPage || (hostingPage && (hub ? nodePage : config.hostingDirectory));
      const relativePath = appPage
        ? "index.html"
        : (nodePage ? decodePath(pathname) : decodedPath).slice(1);
      const requestedPath = resolve(clientRoot, relativePath);
      let canonicalPath: string;
      try {
        canonicalPath = await realpath(requestedPath);
      } catch (error) {
        if (!isMissingFile(error)) throw error;
        sendText(response, 404, "Not found", headOnly);
        return;
      }

      if (hub && appPage && canonicalPath.startsWith(clientRootPrefix)) {
        const index = await readFile(canonicalPath, "utf8");
        if (response.destroyed) return;
        let status = 200;
        if (nodePage && (diffId || fileViewId)) {
          const controller = new AbortController();
          const abort = () => controller.abort();
          response.once("close", abort);
          try {
            if (diffId) {
              status =
                (await options.diffPageStatus?.(nodePage[1], diffId, controller.signal)) ?? 502;
            } else if (fileViewId) {
              status =
                (await options.filePreviewStatus?.(nodePage[1], fileViewId, controller.signal)) ??
                502;
            }
          } finally {
            response.off("close", abort);
          }
        }
        if (response.destroyed) return;
        sendText(
          response,
          status,
          index.replace("</head>", '<meta name="ahub-multi-node"></head>'),
          headOnly,
          "text/html; charset=utf-8",
          { kind: "app-document", request },
        );
        return;
      }
      const pageStatus =
        (diffId && diffs && !(await diffs.exists(diffId))) ||
        (fileViewId && files && !(await files.previewExists(fileViewId)))
          ? 404
          : 200;
      if (canonicalPath.startsWith(clientRootPrefix)) {
        const assetPath = canonicalPath.slice(clientRootPrefix.length).split(sep).join("/");
        const cache = assetPath.startsWith("assets/")
          ? "immutableAsset"
          : CACHEABLE_APP_IMAGE.test(assetPath)
            ? "publicImage"
            : "noCache";
        if (
          await serveFile(
            response,
            canonicalPath,
            headOnly,
            pageStatus,
            appPage ? { kind: "app-document", request } : { kind: "static-asset", cache },
            (error) => reportRequestError(request, response, error, options),
          )
        ) {
          return;
        }
      }
      sendText(response, 404, "Not found", headOnly);
    } catch (error) {
      if (!(error instanceof MalformedRequestError) || response.headersSent) {
        reportRequestError(request, response, error, options);
        return;
      }
      sendJson(
        response,
        400,
        { error: { code: "bad_request", message: "Malformed request" } },
        headOnly,
      );
    }
  };

  if (!config.tls.enabled) {
    const server = createHttpServer(requestListener);
    return attachLifecycle(server, closeServices, upgrades);
  }

  const requireClientCertificate = config.tls.certificateAuthorityPath !== undefined;
  const server = createHttpsServer(
    {
      cert: readFileSync(config.tls.certificatePath),
      key: readFileSync(config.tls.privateKeyPath),
      ...(config.tls.certificateAuthorityPath
        ? { ca: readFileSync(config.tls.certificateAuthorityPath) }
        : {}),
      minVersion: "TLSv1.2",
      requestCert: requireClientCertificate,
      rejectUnauthorized: requireClientCertificate,
    },
    requestListener,
  );
  return attachLifecycle(server, closeServices, upgrades);
}

/** Own startup cleanup as well as the server's pre-drain shutdown hook. */
export async function startServer(
  config: ServerConfig,
  apiRouter: ApiRouter,
  closeServices: () => void,
  upgrades?: ServerUpgradeHandler,
  options: ServerOptions = {},
) {
  let primary: ReturnType<typeof createServer> | undefined;
  let local: ReturnType<typeof createServer> | undefined;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    upgrades?.close();
    closeServices();
  };
  // Listener shutdown must leave shared WebSocket cleanup to the owner above.
  const listenerUpgrades = upgrades && {
    handle: upgrades.handle.bind(upgrades),
    close: () => {},
  };
  try {
    primary = createServer(config, apiRouter, () => {}, listenerUpgrades, options);
    await listenServer(primary, config.port, config.host);
    if (config.localPort !== undefined) {
      local = createServer(
        { ...config, tls: { enabled: false } },
        apiRouter,
        () => {},
        listenerUpgrades,
        options,
      );
      const localHost = config.localHost ?? LOOPBACK_HOST;
      await listenServer(local, config.localPort, localHost);
      const address = local.address();
      if (address && typeof address === "object") {
        const urlHost = localHost.includes(":") ? `[${localHost}]` : localHost;
        console.log(`Agent Hub local HTTP listening on http://${urlHost}:${address.port}`);
      }
    }
    const server = primary;
    const close = server.close.bind(server);
    server.close = ((callback?: (error?: Error) => void) => {
      let pending = local ? 2 : 1;
      let failure: Error | undefined;
      const finished = (error?: Error) => {
        failure ??= error;
        if (--pending === 0) callback?.(failure);
      };
      cleanup();
      close(finished);
      local?.close(finished);
      return server;
    }) as typeof server.close;
    return server;
  } catch (error) {
    cleanup();
    for (const server of [local, primary]) {
      if (server?.listening) {
        server.close();
        server.closeAllConnections();
      }
    }
    throw error;
  }
}

export function listenServer(server: NetServer, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.removeListener("error", onError);
      server.removeListener("listening", onListening);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onListening = () => {
      cleanup();
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function attachLifecycle<T extends ReturnType<typeof createHttpServer>>(
  server: T,
  closeServices: () => void,
  upgrades?: ServerUpgradeHandler,
): T {
  server.on("upgrade", (request, socket, head) => {
    if (upgrades) upgrades.handle(request, socket, head);
    else socket.destroy();
  });
  const close = server.close.bind(server);
  const mutable = server as unknown as {
    close(callback?: (error?: Error) => void): T;
  };
  mutable.close = (callback?: (error?: Error) => void) => {
    upgrades?.close();
    closeServices();
    close(callback);
    return server;
  };
  return server;
}
