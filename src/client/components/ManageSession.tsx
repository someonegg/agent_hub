import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { HubOperation, InteractionResponse, SessionAgent } from "../../shared/api-contract";
import type { SessionDetail } from "../../shared/domain";

import { api } from "../api/client";
import { t } from "../i18n";
import { type OperationController, OperationStatus } from "./OperationStatus";
import { RequestError } from "./RequestError";

interface ManageSessionProps {
  management?: SessionAgent["management"];
  interaction?: InteractionResponse | null;
  session: SessionDetail;
  statusTarget?: HTMLElement | null;
  controller: OperationController;
  showStatus?: boolean;
  onStart?: () => void;
  onHandoffBusyChange?: (busy: boolean) => void;
}

export function ManageSession({
  management,
  interaction,
  session,
  statusTarget,
  controller,
  showStatus: showStatusProp,
  onStart,
  onHandoffBusyChange,
}: ManageSessionProps) {
  useTranslation();
  const showStatus =
    showStatusProp ??
    (controller.operation?.type === "archive" || controller.operation?.type === "delete");
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<unknown>(null);
  const handoffInFlight = useRef(false);
  const handoffBusyReported = useRef(false);
  const handoffGeneration = useRef(0);
  const onHandoffBusyChangeRef = useRef(onHandoffBusyChange);
  const mounted = useRef(true);
  const reportHandoffBusy = (nextBusy: boolean) => {
    if (handoffBusyReported.current === nextBusy) return;
    handoffBusyReported.current = nextBusy;
    onHandoffBusyChangeRef.current?.(nextBusy);
  };
  const invalidateHandoff = () => {
    handoffGeneration.current += 1;
    handoffInFlight.current = false;
  };
  useLayoutEffect(() => {
    onHandoffBusyChangeRef.current = onHandoffBusyChange;
  }, [onHandoffBusyChange]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      invalidateHandoff();
      reportHandoffBusy(false);
    };
  }, []);
  useLayoutEffect(() => {
    setHandoffBusy(false);
    setHandoffError(null);
    return () => {
      invalidateHandoff();
      reportHandoffBusy(false);
    };
  }, [session.id]);
  const busy = controller.busy || handoffBusy;
  const runHandoff = async () => {
    if (busy || handoffInFlight.current) return;
    handoffInFlight.current = true;
    const generation = ++handoffGeneration.current;
    setHandoffBusy(true);
    setHandoffError(null);
    reportHandoffBusy(true);
    try {
      await api.handoffPaneBinding(session.id);
    } catch (reason) {
      if (mounted.current && handoffGeneration.current === generation) setHandoffError(reason);
    } finally {
      if (handoffGeneration.current === generation) {
        handoffInFlight.current = false;
        if (mounted.current) {
          setHandoffBusy(false);
          reportHandoffBusy(false);
        }
      }
    }
  };
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const closeDeleteDialog = () => setDeleteOpen(false);
  useEffect(() => {
    if (deleteOpen) deleteDialog.current?.showModal();
    else deleteDialog.current?.close();
  }, [deleteOpen]);
  const menu = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const actionMenu = useRef<HTMLDivElement>(null);
  const focusMenuOnOpen = useRef(false);
  const menuId = useId();
  const closeMenu = () => {
    setMenuOpen(false);
    menuTrigger.current?.focus();
  };
  const startOperation = (request: () => Promise<HubOperation>) => {
    setHandoffError(null);
    onStart?.();
    void controller.start(request);
  };
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const position = () => {
      const host = menu.current;
      const popup = actionMenu.current;
      if (!host || !popup) return;
      popup.style.left = "";
      popup.style.right = "";
      const margin = 8;
      const rect = popup.getBoundingClientRect();
      if (rect.width <= 0) return;
      const hostRect = host.getBoundingClientRect();
      if (rect.right > window.innerWidth - margin) {
        if (hostRect.right - rect.width >= margin) {
          popup.style.left = "auto";
          popup.style.right = "0px";
        } else {
          popup.style.left = `${Math.max(margin, window.innerWidth - margin - rect.width) - hostRect.left}px`;
          popup.style.right = "auto";
        }
      } else if (rect.left < margin) {
        popup.style.left = `${margin - hostRect.left}px`;
        popup.style.right = "auto";
      }
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [menuOpen]);
  useEffect(() => {
    if (!menuOpen) return;
    if (focusMenuOnOpen.current) {
      focusMenuOnOpen.current = false;
      actionMenu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
    const close = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuOpen]);
  const menuControls = (
    <div
      className="session-menu-host"
      ref={menu}
      onKeyDown={(event) => {
        if (event.key === "Escape") closeMenu();
      }}
    >
      <button
        ref={menuTrigger}
        type="button"
        className="session-menu-trigger"
        aria-label={t("sessionManagement")}
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        onClick={(event) => {
          focusMenuOnOpen.current = !menuOpen && event.detail === 0;
          if (!focusMenuOnOpen.current) event.currentTarget.focus({ preventScroll: true });
          setMenuOpen(!menuOpen);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="3.25" cy="8" r="1.25" />
          <circle cx="8" cy="8" r="1.25" />
          <circle cx="12.75" cy="8" r="1.25" />
        </svg>
      </button>
      {menuOpen ? (
        <div className="session-action-menu" id={menuId} ref={actionMenu}>
          {management?.archive !== false && session.status !== "archived" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                closeMenu();
                startOperation(() => api.archiveSession(session.id));
              }}
            >
              {t("archiveSession")}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              closeMenu();
              setDeleteOpen(true);
            }}
          >
            {t("deleteSession")}
          </button>
          {interaction?.supported && interaction.state === "connected" ? (
            <>
              <button
                type="button"
                title={t("handOffThisPaneSBindingToTheActiveAgentSession")}
                disabled={busy}
                onClick={() => {
                  closeMenu();
                  void runHandoff();
                }}
              >
                {t("handoff")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  closeMenu();
                  startOperation(() => api.exitSession(session.id));
                }}
              >
                {t("exitSession")}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  const operationDetails =
    showStatus || handoffError ? (
      <div className="session-operation-details">
        {showStatus ? <OperationStatus controller={controller} /> : null}
        {handoffError ? (
          <div className="interaction-error" role="alert">
            <span>
              <RequestError error={handoffError} />
            </span>
            <button
              type="button"
              onClick={() => setHandoffError(null)}
              aria-label={t("dismissInteractionError")}
            >
              ×
            </button>
          </div>
        ) : null}
      </div>
    ) : null;
  return (
    <>
      {statusTarget && operationDetails ? createPortal(operationDetails, statusTarget) : null}
      <div className="session-management">
        {menuControls}
        <dialog
          ref={deleteDialog}
          className="create-session"
          aria-label={t("deleteSession")}
          onCancel={closeDeleteDialog}
          onClose={closeDeleteDialog}
        >
          <h2>{t("deleteSessionLabel")}</h2>
          <p>{t("deleteSessionConfirmation")}</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              closeDeleteDialog();
              startOperation(() => api.deleteSession(session.id));
            }}
          >
            <button type="button" autoFocus onClick={closeDeleteDialog}>
              {t("cancel")}
            </button>
            <button type="submit" disabled={busy}>
              {t("confirmDelete")}
            </button>
          </form>
        </dialog>
        {statusTarget ? null : operationDetails}
      </div>
    </>
  );
}
