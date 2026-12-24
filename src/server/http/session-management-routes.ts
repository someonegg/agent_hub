import { isPermissionMode } from "../../shared/permission-mode.js";
import { parseLaunchOverrides } from "../../shared/session-launch-overrides.js";
import { TASK_NAME_ERROR, validTaskName } from "../../shared/task-name.js";
import { ManagementError, type OperationService } from "../management/operation-service.js";
import type { ApiRouteHandler } from "./api-route-handler.js";
import { isSameOrigin } from "./origin.js";
import { readJsonObject, RequestBodyError } from "./request-body.js";
import { sendJson } from "./router.js";
import { SESSION_ID_PATTERN, SESSION_ROOT, sessionPath } from "./session-path.js";

const OPERATION_PATH = /^\/api\/v1\/operations\/[^/]+$/;
const SESSION_PATH = new RegExp(`^${SESSION_ROOT}/${SESSION_ID_PATTERN}(?:/(?:archive|exit))?$`);

export function createSessionManagementRoutes(operations?: OperationService): ApiRouteHandler {
  return {
    matches: (url) =>
      OPERATION_PATH.test(url.pathname) ||
      url.pathname === SESSION_ROOT ||
      SESSION_PATH.test(url.pathname),
    async handle(request, response, url) {
      if (!operations) return false;
      if (OPERATION_PATH.test(url.pathname)) {
        if (request.method !== "GET") return false;
        const operationId = url.pathname.slice("/api/v1/operations/".length);
        const operation = await operations.get(operationId);
        if (!operation) {
          throw new ManagementError(
            404,
            "Operation not found; the server may have restarted or the record expired",
          );
        }
        sendJson(response, 200, operation);
        return true;
      }
      const create = url.pathname === SESSION_ROOT;
      const archive = url.pathname.endsWith("/archive");
      const exit = url.pathname.endsWith("/exit");
      const method = create || archive || exit ? "POST" : "DELETE";
      if (request.method !== method) return false;
      if (!isSameOrigin(request)) {
        throw new ManagementError(
          403,
          "Cross-origin management requests are not allowed",
          "forbidden",
        );
      }
      const body = await readJsonObject(request);
      if (create) {
        if (typeof body.requestId !== "string")
          throw new RequestBodyError(400, "invalid_json", "requestId is required");
        let overrides;
        try {
          overrides = parseLaunchOverrides(body.model, body.effort);
        } catch (error) {
          throw new RequestBodyError(400, "invalid_json", (error as Error).message);
        }
        if (body.resumeSessionId !== undefined) {
          if (
            typeof body.resumeSessionId !== "string" ||
            !body.resumeSessionId.trim() ||
            Object.keys(body).some(
              (key) =>
                !["resumeSessionId", "permissionMode", "requestId", "model", "effort"].includes(
                  key,
                ),
            ) ||
            (body.permissionMode !== undefined && !isPermissionMode(body.permissionMode))
          )
            throw new RequestBodyError(
              400,
              "invalid_json",
              "Resume accepts only resumeSessionId, permissionMode, model, effort and requestId",
            );
          sendJson(
            response,
            202,
            operations.create({
              ...overrides,
              resumeSessionId: body.resumeSessionId,
              permissionMode: body.permissionMode,
              requestId: body.requestId,
            }),
          );
          return true;
        }
        if (
          Object.keys(body).some(
            (key) =>
              ![
                "projectDirectory",
                "workingDirectory",
                "taskName",
                "worktree",
                "permissionMode",
                "requestId",
                "agent",
                "model",
                "effort",
              ].includes(key),
          ) ||
          (body.agent !== undefined && typeof body.agent !== "string") ||
          typeof body.projectDirectory !== "string" ||
          (body.workingDirectory !== undefined && typeof body.workingDirectory !== "string") ||
          typeof body.worktree !== "boolean" ||
          (body.permissionMode !== undefined && !isPermissionMode(body.permissionMode))
        ) {
          throw new RequestBodyError(
            400,
            "invalid_json",
            "projectDirectory and worktree are required; permissionMode must be default, auto or yolo if provided",
          );
        }
        if (body.taskName !== undefined && !validTaskName(body.taskName))
          throw new RequestBodyError(400, "invalid_json", TASK_NAME_ERROR);
        sendJson(
          response,
          202,
          operations.create({
            ...overrides,
            ...(typeof body.agent === "string" ? { agent: body.agent } : {}),
            projectDirectory: body.projectDirectory,
            ...(typeof body.taskName === "string" ? { taskName: body.taskName.trim() } : {}),
            ...(typeof body.workingDirectory === "string"
              ? { workingDirectory: body.workingDirectory }
              : {}),
            worktree: body.worktree,
            permissionMode: body.permissionMode ?? "default",
            requestId: body.requestId,
          }),
        );
      } else {
        if (Object.keys(body).length !== 0)
          throw new RequestBodyError(400, "invalid_json", "Expected an empty object");
        const { id: sessionId } = sessionPath(url.pathname);
        await operations.assertSupported(exit ? "exit" : archive ? "archive" : "delete", sessionId);
        sendJson(
          response,
          202,
          operations.manage(exit ? "exit" : archive ? "archive" : "delete", sessionId),
        );
      }
      return true;
    },
    mapError(error, request, response) {
      if (error instanceof ManagementError) {
        sendJson(
          response,
          error.status,
          {
            error: { code: error.code, message: error.message },
          },
          request.method === "HEAD",
        );
        return true;
      }
      return false;
    },
  };
}
