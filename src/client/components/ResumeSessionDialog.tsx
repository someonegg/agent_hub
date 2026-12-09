import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SessionDetail } from "../../shared/domain";
import type { PermissionMode } from "../../shared/permission-mode";
import type { SessionEffort } from "../../shared/session-launch-overrides";

import { api } from "../api/client";
import { t } from "../i18n";
import { usePreferences } from "../state/preferences";
import { newRequestId, type OperationController } from "./OperationStatus";
import { PermissionModeSelect } from "./PermissionModeSelect";
import { RequestError } from "./RequestError";
import { SessionLaunchFields } from "./SessionLaunchFields";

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
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<SessionEffort | "">("");
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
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
            setModel("");
            setEffort("");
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
            const trimmedModel = preferences.showModelOptions ? model.trim() : "";
            const selectedEffort = preferences.showModelOptions ? effort : "";
            const fingerprint = JSON.stringify([
              session.id,
              permissionMode,
              trimmedModel,
              selectedEffort,
            ]);
            if (request.current?.fingerprint !== fingerprint)
              request.current = { fingerprint, id: newRequestId() };
            const requestId = request.current.id;
            onStart?.();
            void controller.start(() =>
              api.createSession({
                resumeSessionId: session.id,
                ...(trimmedModel ? { model: trimmedModel } : {}),
                ...(selectedEffort ? { effort: selectedEffort } : {}),
                permissionMode,
                requestId,
              }),
            );
            setOpen(false);
          }}
        >
          {preferences.showModelOptions && (
            <SessionLaunchFields
              model={model}
              effort={effort}
              disabled={controller.busy}
              onModel={setModel}
              onEffort={setEffort}
            />
          )}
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
