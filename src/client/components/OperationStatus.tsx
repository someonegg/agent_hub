import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HubOperation } from "../../shared/api-contract";

import { t } from "../i18n";
import type { useHubOperation } from "../state/use-hub-operation";
import { AttachCommand } from "./AttachCommand";
import { RequestError } from "./RequestError";

const OPERATION_LABELS = {
  create: "operationCreate",
  archive: "operationArchive",
  delete: "operationDelete",
  exit: "operationExit",
} as const;
const STATUS_LABELS = {
  pending: "statusPending",
  succeeded: "statusSucceeded",
  failed: "statusFailed",
  unknown: "statusUnknown",
} as const;
const PHASE_LABELS = {
  sending_exit: "sendingExitCommand",
  waiting_exit: "waitingForExit",
  archiving: "archiving",
  confirming_archive: "confirmingArchive",
  deleting: "deletingHistory",
  confirming_delete: "confirmingDelete",
} as const;

// getRandomValues is available over HTTP as well as in secure contexts.
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type OperationController = ReturnType<typeof useHubOperation>;

export function OperationStatus({
  controller,
  compact = false,
}: {
  controller: OperationController;
  compact?: boolean;
}) {
  useTranslation();
  const op = controller.operation;
  const [dismissed, setDismissed] = useState<HubOperation | null>(null);
  useEffect(() => {
    if (op?.status !== "succeeded") return;
    const timer = setTimeout(() => setDismissed(op), 2_000);
    return () => clearTimeout(timer);
  }, [op]);
  return (
    <>
      {op && op !== dismissed ? (
        <aside className="operation-status" role="status">
          <strong>
            {t(op.mode === "resume" ? "operationResume" : OPERATION_LABELS[op.type])} ·{" "}
            {t(STATUS_LABELS[op.status])}
          </strong>
          {compact && op.status === "pending" && op.phase ? (
            <p>{t(PHASE_LABELS[op.phase])}</p>
          ) : null}
          {compact ? (
            <details>
              <summary>{t("requestDetails")}</summary>
              {renderDetails()}
            </details>
          ) : (
            renderDetails()
          )}
        </aside>
      ) : null}
      {controller.error ? (
        <div role="alert">
          <p>
            <RequestError error={controller.error} />
          </p>
          {controller.canCheck ? (
            <button type="button" onClick={controller.check}>
              {t("retryStatusCheck")}
            </button>
          ) : controller.errorPhase === "submit" ? (
            <p>{t("useTheOriginalActionButtonToTryAgain")}</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
  function renderDetails() {
    if (!op) return null;
    return (
      <>
        {op.status === "pending" && op.type === "create" ? (
          <p>
            {op.attachCommand
              ? t("noAgentSessionDetectedYetAttachToTmuxToCheckStartupProgress")
              : t("startingAgent")}
          </p>
        ) : null}
        {!compact && op.status === "pending" && op.phase ? (
          <p>{t(PHASE_LABELS[op.phase])}</p>
        ) : null}
        {op.attachCommand ? <AttachCommand command={op.attachCommand} /> : null}
        {op.status === "unknown" ? (
          <p>
            {t("trackingHasStoppedRefreshTheSessionListToCheckTheResult")}{" "}
            {op.type === "create"
              ? t("attachToTmuxBeforeTryingAgainCreatingAgainMayStartAnotherSession")
              : t("checkTheCurrentStateBeforeTryingAgain")}
          </p>
        ) : null}
        {op.error ? (
          <p>
            <RequestError error={op.error} />
          </p>
        ) : null}
        <small>
          {t("operation")} {op.operationId}
        </small>
      </>
    );
  }
}
