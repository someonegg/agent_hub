import type { IncomingMessage, ServerResponse } from "node:http";

import type { ApiError } from "../../shared/api-contract.js";
import { applyResponsePolicy } from "./security.js";

export interface ApiErrorLogger {
  error(
    message: string,
    context: {
      readonly requestId: string;
      readonly error: unknown;
      readonly method?: string;
      readonly path?: string;
    },
  ): void;
}

export interface ApiRouterOptions {
  readonly logger?: ApiErrorLogger;
  readonly requestId?: () => string;
}

export type ApiRouter = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<boolean> | boolean;

export function sendJson(
  response: ServerResponse,
  status: number,
  body: ApiError | object,
  headOnly = false,
): void {
  const json = JSON.stringify(body);
  response.statusCode = status;
  applyResponsePolicy(response, { kind: "api" });
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(json));
  response.end(headOnly ? undefined : json);
}

export function sendEmpty(response: ServerResponse, status: number): void {
  response.statusCode = status;
  applyResponsePolicy(response, { kind: "api" });
  response.end();
}

export const emptyApiRouter: ApiRouter = (request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (!pathname.startsWith("/api/")) return false;
  sendJson(
    response,
    404,
    { error: { code: "not_found", message: "API endpoint not found" } },
    request.method === "HEAD",
  );
  return true;
};
