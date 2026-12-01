import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SessionDetail } from "../../shared/domain";
import type { PermissionMode } from "../../shared/permission-mode";

import { api } from "../api/client";
import { t } from "../i18n";
import { usePreferences } from "../state/preferences";
import { newRequestId, type OperationController } from "./OperationStatus";
import { PermissionModeSelect } from "./PermissionModeSelect";
import { RequestError } from "./RequestError";

export function ResumeSession({
  session,
  controller,
  onStart,
}: {
  session: SessionDetail;
  controller: OperationController;
  onStart?: () => void;
}) {
  useTranslation();
  const preferences = usePreferences();
  const [open, setOpen] = useState(false);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("default");
  const request = useRef<{ permissionMode: PermissionMode; id: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) {
      dialog.current?.showModal?.();
      dialog.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    } else dialog.current?.close?.();
  }, [open]);
  useEffect(() => {
    if (controller.operation && controller.operation.status !== "pending") request.current = null;
    if (controller.operation?.status === "succeeded") setOpen(false);
  }, [controller.operation]);
  return (
    <>
      {session.resume.allowed ? (
        <button
          type="button"
          className="interaction-management-trigger"
          disabled={controller.busy}
          onClick={() => {
            setPermissionMode(preferences.permissionMode);
            setOpen(true);
          }}
        >
          {t("resume")}
        </button>
      ) : (
        <span className="resume-reason">
          <RequestError error={session.resume.reason} summary="resumeUnavailable" />
        </span>
      )}
      <dialog
        ref={dialog}
        className="create-session"
        aria-label={t("resumeSession")}
        onCancel={() => setOpen(false)}
      >
        <button
          type="button"
          className="dialog-close"
          aria-label={t("closeResumeSession")}
          onClick={() => setOpen(false)}
        >
          ×
        </button>
        <h2 tabIndex={-1}>{t("resumeSession")}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!request.current || request.current.permissionMode !== permissionMode)
              request.current = { permissionMode, id: newRequestId() };
            const requestId = request.current.id;
            onStart?.();
            void controller.start(() =>
              api.createSession({
                resumeSessionId: session.id,
                permissionMode,
                requestId,
              }),
            );
            setOpen(false);
          }}
        >
          <PermissionModeSelect
            value={permissionMode}
            onChange={setPermissionMode}
            disabled={controller.busy}
          />
          <button type="submit" disabled={controller.busy || !session.resume.allowed}>
            {t("resumeSession")}
          </button>
        </form>
      </dialog>
    </>
  );
}
