import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HubOperation, SessionAgent } from "../../shared/api-contract";
import type { SessionEffort } from "../../shared/session-launch-overrides";

import { api } from "../api/client";
import { t } from "../i18n";
import { currentNode } from "../node-path";
import { browserStorage } from "../state/browser-storage";
import { usePreferences } from "../state/preferences";
import { useHubOperation } from "../state/use-hub-operation";
import { newRequestId, OperationStatus } from "./OperationStatus";
import { PermissionModeSelect } from "./PermissionModeSelect";
import { ProjectDirectory } from "./ProjectDirectory";
import { SessionLaunchFields } from "./SessionLaunchFields";

interface CreateSessionProps {
  agents?: readonly SessionAgent[];
  selectedAgent?: string;
  project: string;
  projects: readonly { project: string }[];
  onCreated: (op: HubOperation) => void;
  onClose: () => void;
}

export function CreateSession({
  agents = [],
  selectedAgent = "",
  project,
  projects,
  onCreated,
  onClose,
}: CreateSessionProps) {
  useTranslation();
  const preferences = usePreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const node = currentNode();
  const projectKey = "ahub.create-project";
  const launchDirectory = project || (node && browserStorage.getItem(projectKey)) || "";
  const [directory, setDirectory] = useState(launchDirectory);
  const initialAgent =
    selectedAgent ||
    agents.find((agent) => agent.nickname === preferences.defaultAgent)?.nickname ||
    agents[0]?.nickname ||
    "";
  const [agent, setAgent] = useState(initialAgent);
  useEffect(() => {
    dialog.current?.showModal?.();
    dialog.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }, []);
  const [worktree, setWorktree] = useState(preferences.worktree);
  const [permissionMode, setPermissionMode] = useState(preferences.permissionMode);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<SessionEffort | "">("");
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const controller = useHubOperation(
    "create",
    (operation) => {
      dialog.current?.close();
      onCreated(operation);
    },
    {
      lifetime: "mount",
      onTerminal: () => {
        request.current = null;
      },
    },
  );
  function close() {
    dialog.current?.close();
    onClose();
  }
  return (
    <dialog
      ref={dialog}
      className="create-session"
      aria-label={t("newSession")}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <button
        type="button"
        className="dialog-close"
        aria-label={t("closeNewSession")}
        onClick={close}
      >
        ×
      </button>
      <h2 tabIndex={-1}>{t("newSession")}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const trimmedModel = preferences.showModelOptions ? model.trim() : "";
          const selectedEffort = preferences.showModelOptions ? effort : "";
          const fingerprint = JSON.stringify([
            agent,
            directory,
            worktree,
            permissionMode,
            trimmedModel,
            selectedEffort,
          ]);
          void controller.start(async () => {
            if (request.current?.fingerprint !== fingerprint) {
              request.current = { fingerprint, id: newRequestId() };
            }
            return api.createSession({
              ...(agent ? { agent } : {}),
              projectDirectory: directory,
              worktree,
              ...(trimmedModel ? { model: trimmedModel } : {}),
              ...(selectedEffort ? { effort: selectedEffort } : {}),
              permissionMode,
              requestId: request.current.id,
            });
          });
        }}
      >
        {agents.length > 1 ? (
          <label>
            {t("agent")}
            <select
              required
              aria-label={t("sessionAgent")}
              value={agent}
              disabled={controller.busy}
              onChange={(event) => setAgent(event.target.value)}
            >
              <option value="" disabled>
                {t("selectAnAgent")}
              </option>
              {agents.map((agent) => (
                <option key={agent.nickname} value={agent.nickname}>
                  {agent.nickname} · {agent.runtimeName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <ProjectDirectory
          value={directory}
          projects={projects}
          disabled={controller.busy}
          onChange={(directory) => {
            setDirectory(directory);
            if (node) browserStorage.setItem(projectKey, directory, node);
          }}
        />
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
        <label className="check-row">
          <input
            type="checkbox"
            checked={worktree}
            onChange={(event) => setWorktree(event.target.checked)}
            disabled={controller.busy}
          />
          {t("enableWorktree")}
        </label>
        <OperationStatus controller={controller} />
        <button
          type="submit"
          disabled={
            controller.busy ||
            !directory.startsWith("/") ||
            (agents.length > 1 && !agents.some((item) => item.nickname === agent))
          }
        >
          {controller.busy ? t("creating") : t("createSession")}
        </button>
      </form>
    </dialog>
  );
}
