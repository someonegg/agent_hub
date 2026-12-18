import type { InteractionActivity } from "../../shared/api-contract";
import type { SessionContextWindow } from "../../shared/domain";

import { ApiClientError } from "../api/client";
import { useSessionInteraction } from "../state/use-session-interaction";
import { useTerminalPreview } from "../state/use-terminal-preview";
import { InteractionRegion } from "./InteractionRegion";

interface SessionInteractionProps {
  dockTarget?: HTMLElement | null;
  previewTarget?: HTMLElement | null;
  messageScroll?: HTMLElement | null;
  managementBusy?: boolean;
  activity?: InteractionActivity;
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
  contextWindow = null,
  sessionId,
  messagesReady,
  hasMoreMessages,
  onMessagePreview,
  previewAutoExpandKey = null,
}: SessionInteractionProps) {
  const controller = useSessionInteraction(sessionId);

  const preview = useTerminalPreview(sessionId, previewAutoExpandKey);

  const sendMessage = async (message: string) => {
    const dismissPreview = /^\/[A-Za-z]+$/.test(message.trimEnd())
      ? undefined
      : onMessagePreview?.(message);
    try {
      await controller.sendMessage(message);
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
