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
import { SessionLaunchFields } from "./SessionLaunchFields";

export function ResumeSessionDialog({
  open,
  session,
  controller,
  onClose,
  onStart,
}: {
  open: boolean;
  session: SessionDetail;
  controller: OperationController;
  onClose: () => void;
  onStart?: () => void;
}) {
  useTranslation();
  const preferences = usePreferences();
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(preferences.permissionMode);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<SessionEffort | "">("");
  const defaultPermissionMode = useRef(preferences.permissionMode);
  defaultPermissionMode.current = preferences.permissionMode;
  const submitDisabled = controller.busy || !session.resume.allowed;
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) {
      setPermissionMode(defaultPermissionMode.current);
      setModel("");
      setEffort("");
      dialog.current?.showModal?.();
      dialog.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    } else dialog.current?.close?.();
  }, [open]);
  useEffect(() => {
    if (controller.operation && controller.operation.status !== "pending") request.current = null;
    if (controller.operation?.status === "succeeded") onClose();
  }, [controller.operation, onClose]);
  return (
    <dialog
      ref={dialog}
      className="create-session"
      aria-label={t("resumeSession")}
      onCancel={onClose}
      onClose={onClose}
    >
      <button
        type="button"
        className="dialog-close"
        aria-label={t("closeResumeSession")}
        onClick={onClose}
      >
        ×
      </button>
      <h2 tabIndex={-1}>{t("resumeSession")}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (submitDisabled) return;
          const trimmedModel = preferences.showModelOptions ? model.trim() : "";
          const selectedEffort = preferences.showModelOptions ? effort : "";
          const options = {
            resumeSessionId: session.id,
            ...(trimmedModel ? { model: trimmedModel } : {}),
            ...(selectedEffort ? { effort: selectedEffort } : {}),
            permissionMode,
          };
          const fingerprint = JSON.stringify(options);
          if (request.current?.fingerprint !== fingerprint)
            request.current = { fingerprint, id: newRequestId() };
          const requestId = request.current.id;
          onStart?.();
          void controller.start(() => api.createSession({ ...options, requestId }));
          onClose();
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
        <button type="submit" disabled={submitDisabled}>
          {t("resumeSession")}
        </button>
      </form>
    </dialog>
  );
}
