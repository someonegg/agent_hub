import type { IncomingMessage, ServerResponse } from "node:http";

import type { UpdateRevision } from "../../shared/api-contract.js";
import type { SessionReader } from "../application/session-reader.js";
import {
  CatalogCapacityError,
  type SessionCatalogService,
} from "../catalog/session-catalog-service.js";
import { RepositoryQueryError } from "../repository/session-queries.js";
import {
  SessionUpdatesError,
  type SessionUpdatesService,
} from "../updates/session-updates-service.js";
import type { ApiRouteHandler } from "./api-route-handler.js";
import { invalid, only, optional } from "./query-params.js";
import { sendEmpty, sendJson } from "./router.js";
import { isOpaqueId, readPathname, SESSION_ROOT, sessionPath } from "./session-path.js";

/** Base64url-encoded SHA-256 revisions. */
const REVISION_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createSessionReadRoutes(dependencies: {
  readonly sessions: SessionReader;
  readonly updates: SessionUpdatesService;
  readonly catalog: SessionCatalogService;
}): ApiRouteHandler {
  return {
    matches: () => true,
    async handle(request, response, url) {
      const pathname = readPathname(request, url);
      const headOnly = request.method === "HEAD";
      const readMethod = request.method === "GET" || headOnly;
      if (!readMethod) return false;
      if (pathname === SESSION_ROOT) {
        only(url.searchParams, ["wait", "revision", "sessionId", "sessionRevision"]);
        const revision = parseWaitRevision(url.searchParams);
        const sessionId = optional(url.searchParams, "sessionId");
        const sessionRevision = optional(url.searchParams, "sessionRevision");
        if (sessionId !== undefined && !isOpaqueId(sessionId)) invalid("sessionId is malformed");
        if (sessionRevision !== undefined && !REVISION_PATTERN.test(sessionRevision))
          invalid("sessionRevision is malformed");
        if (sessionRevision !== undefined && (revision === undefined || sessionId === undefined))
          invalid("sessionRevision requires wait=true and sessionId");
        if (headOnly || revision === undefined) {
          const result = await dependencies.catalog.read(sessionId);
          sendJson(response, 200, result, headOnly);
          return true;
        }
        return sendWaitResponse(request, response, (signal) =>
          dependencies.catalog.wait(
            {
              revision,
              sessionId,
              sessionRevision: sessionRevision as UpdateRevision | undefined,
            },
            signal,
          ),
        );
      }
      if (!pathname.startsWith(`${SESSION_ROOT}/`)) {
        return notFound(response, headOnly);
      }
      const { id, segments } = sessionPath(pathname);
      if (!isOpaqueId(id)) return notFound(response, headOnly);
      if (segments.length === 1 && segments[0] === "messages") {
        only(url.searchParams, ["limit", "after", "before", "wait", "revision"]);
        const limit = optional(url.searchParams, "limit");
        const after = optional(url.searchParams, "after");
        const before = optional(url.searchParams, "before");
        const revision = parseWaitRevision(url.searchParams);
        if (before !== undefined && revision !== undefined)
          invalid("before cannot be combined with wait=true");
        const baseQuery = {
          limit: limit === undefined ? undefined : integer(limit, "limit"),
          after: after === undefined ? undefined : integer(after, "after"),
        };
        if (headOnly || revision === undefined) {
          // Plain reads go straight to the reader; waiter capacity bounds only long polls.
          const result = await dependencies.sessions.messages(id, {
            ...baseQuery,
            before: before === undefined ? undefined : integer(before, "before"),
          });
          if (result === null) return notFound(response, headOnly, "session_not_found");
          sendJson(response, 200, result, headOnly);
          return true;
        }
        return sendWaitResponse(request, response, (signal) =>
          dependencies.updates.wait(id, { ...baseQuery, wait: true, revision }, signal),
        );
      }
      if (segments.length === 0) {
        if ([...url.searchParams].length > 0) {
          invalid("session metadata does not accept query parameters");
        }
        const result = await dependencies.sessions.getSession(id);
        if (result === null) {
          return notFound(response, headOnly, "session_not_found");
        }
        sendJson(response, 200, result, headOnly);
        return true;
      }
      return notFound(response, headOnly);
    },
    mapError(error, request, response) {
      if (error instanceof SessionUpdatesError) {
        const status = error.code === "session_not_found" ? 404 : 429;
        if (status === 429) response.setHeader("Retry-After", "2");
        sendJson(
          response,
          status,
          { error: { code: error.code, message: error.message } },
          request.method === "HEAD",
        );
        return true;
      }
      if (error instanceof CatalogCapacityError) {
        response.setHeader("Retry-After", "2");
        sendJson(
          response,
          429,
          { error: { code: "catalog_capacity_exceeded", message: error.message } },
          request.method === "HEAD",
        );
        return true;
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        if (!response.destroyed) sendEmpty(response, 204);
        return true;
      }
      if (!(error instanceof RepositoryQueryError)) return false;
      sendJson(
        response,
        400,
        { error: { code: error.code, message: error.message } },
        request.method === "HEAD",
      );
      return true;
    },
  };
}

async function sendWaitResponse(
  request: IncomingMessage,
  response: ServerResponse,
  read: (signal: AbortSignal) => Promise<object | null>,
): Promise<true> {
  const abort = new AbortController();
  const disconnect = () => {
    if (!response.writableEnded) abort.abort();
  };
  request.once("aborted", disconnect);
  response.once("close", disconnect);
  try {
    const result = await read(abort.signal);
    if (abort.signal.aborted || response.destroyed) return true;
    if (result === null) sendEmpty(response, 204);
    else sendJson(response, 200, result);
    return true;
  } finally {
    request.removeListener("aborted", disconnect);
    response.removeListener("close", disconnect);
  }
}

function parseWaitRevision(params: URLSearchParams): UpdateRevision | undefined {
  const wait = optional(params, "wait");
  const revision = optional(params, "revision");
  if (wait !== undefined && wait !== "true" && wait !== "false")
    invalid("wait must be true or false");
  if (revision !== undefined && !REVISION_PATTERN.test(revision)) invalid("revision is malformed");
  if (wait === "true") {
    if (revision === undefined) invalid("wait=true requires revision");
    return revision as UpdateRevision;
  }
  if (revision !== undefined) invalid("revision requires wait=true");
}

function integer(value: string, name: string): number {
  if (!/^\d+$/.test(value)) invalid(`${name} must be an integer`);
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    invalid(`${name} is outside the supported range`);
  }
  return result;
}

function notFound(response: ServerResponse, headOnly: boolean, code = "not_found"): true {
  sendJson(response, 404, { error: { code, message: "API resource not found" } }, headOnly);
  return true;
}
