import { type ComponentProps, useState } from "react";
import { screen } from "@testing-library/react";
import { vi } from "vitest";

import type { InteractionActivity } from "../../src/shared/api-contract";
import type { UploadAttachment } from "../../src/shared/uploads";

import { InteractionRegion } from "../../src/client/components/InteractionRegion";

export function props(activity: InteractionActivity = null) {
  return {
    sessionId: "session-a",
    activity,
    actionsDisabled: false,
    error: null,
    onDismissError: vi.fn(),
    onExpandPreview: vi.fn(),
    onSendMessage: vi.fn().mockResolvedValue(undefined),
    onSendKeys: vi.fn().mockResolvedValue(undefined),
    preview: null,
    previewBusy: false,
    previewStopped: false,
    onRetryPreview: vi.fn(),
    previewError: null,
    onTogglePreview: vi.fn(),
  };
}

export function getPreviewBody(toggle = screen.getByRole("button", { name: "Terminal" })) {
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

export function StatefulInteractionRegion(
  properties: Omit<ComponentProps<typeof InteractionRegion>, "previewExpanded">,
) {
  const [expanded, setExpanded] = useState(properties.preview !== null);
  return (
    <InteractionRegion
      {...properties}
      previewExpanded={expanded}
      onExpandPreview={() => {
        properties.onExpandPreview();
        setExpanded(true);
      }}
      onTogglePreview={() => {
        properties.onTogglePreview();
        setExpanded((value) => !value);
      }}
    />
  );
}

export function uploadResult(path: string): UploadAttachment {
  return {
    path,
    id: path,
    sessionId: "test-session",
    filename: path.split("/").at(-1)!,
    size: 1,
    type: path.endsWith(".txt") ? "text/plain" : "image/png",
    uploadedAt: "2026-01-01T00:00:00.000Z",
  };
}
