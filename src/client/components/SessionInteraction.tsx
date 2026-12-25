import type { InteractionActivity } from "../../shared/api-contract";
import type { SessionContextWindow } from "../../shared/domain";

import { ApiClientError } from "../api/client";
import { slashCommandKind } from "../slash-command";
import { useSessionInteraction } from "../state/use-session-interaction";
import { useTerminalPreview } from "../state/use-terminal-preview";
import { InteractionRegion } from "./InteractionRegion";

interface SessionInteractionProps {
  dockTarget?: HTMLElement | null;
  previewTarget?: HTMLElement | null;
  messageScroll?: HTMLElement | null;
  managementBusy?: boolean;
  activity?: InteractionActivity;
  contextCommand?: string;
  contextWindow?: SessionContextWindow | null;
  sessionId: string;
  messagesReady?: boolean;
  hasMoreMessages?: boolean;
  onMessagePreview?: (message: string) => () => void;
  previewAutoExpandKey?: string | null;
}

export function SessionInteraction(props: SessionInteractionProps) {
  return <SessionInteractionPanel key={props.sessionId} {...props} />;
}

function SessionInteractionPanel({
  dockTarget,
  previewTarget,
  messageScroll,
  managementBusy,
  activity = null,
  contextCommand,
  contextWindow = null,
  sessionId,
  messagesReady,
  hasMoreMessages,
  onMessagePreview,
  previewAutoExpandKey = null,
}: SessionInteractionProps) {
  const controller = useSessionInteraction(sessionId);

  const preview = useTerminalPreview(sessionId, previewAutoExpandKey);

  const sendPreviewCommand = (command: string) => {
    controller.clearError();
    // Preview commands use the terminal for feedback regardless of delivery status.
    return controller.sendMessage(command, { reportError: false }).catch(() => undefined);
  };

  const sendMessage = async (message: string, options?: { reportError?: boolean }) => {
    const kind = slashCommandKind(message);
    if (kind === "preview") return sendPreviewCommand(message);
    const dismissPreview = kind === "exit" ? undefined : onMessagePreview?.(message);
    try {
      await controller.sendMessage(message, options);
    } catch (reason) {
      dismissPreview?.();
      if (reason instanceof ApiClientError && reason.code === "message_not_submitted")
        preview.onExpandPreview();
      throw reason;
    }
  };

  return (
    <InteractionRegion
      sessionId={sessionId}
      messagesReady={messagesReady}
      hasMoreMessages={hasMoreMessages}
      dockTarget={dockTarget}
      previewTarget={previewTarget}
      messageScroll={messageScroll}
      activity={activity}
      onSendContextCommand={contextCommand ? () => sendPreviewCommand(contextCommand) : undefined}
      contextWindow={contextWindow}
      actionsDisabled={!!managementBusy}
      interactionSending={controller.pendingOperation === "send"}
      error={controller.error}
      errorDetail={controller.errorDetail}
      onDismissError={controller.clearError}
      onSendMessage={sendMessage}
      onSendKeys={controller.sendTerminalKeys}
      {...preview}
    />
  );
}
