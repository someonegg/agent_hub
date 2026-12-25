import type { ServerConfig } from "./config.js";
import { createAhub } from "./create-hub.js";
import { createApiRouter } from "./http/api-router.js";
import { startServer } from "./http/create-server.js";
import { createHostingStores } from "./http/hosting-routes.js";
import { createTerminalPreviewWebSocket } from "./http/terminal-preview-websocket.js";
import { uploadDirectory, UploadStore } from "./uploads/store.js";

export async function startNode(config: ServerConfig) {
  const uploads = new UploadStore(await uploadDirectory(config.uploadDirectory));
  await uploads.initialize();
  const hosting = config.hostingDirectory
    ? createHostingStores(config.hostingDirectory)
    : undefined;
  const hub = await createAhub({
    agents: config.agents,
    socket: config.tmuxSocket,
    interactionEnabled: config.interactionEnabled,
    trustWorkspaceForSession: config.trustWorkspaceForSession,
    homeDirectory: config.homeDirectory,
    uploads,
  });
  return startServer(
    config,
    createApiRouter({ ...hub, uploads }),
    hub.close,
    createTerminalPreviewWebSocket(hub.interaction),
    { uploads, hosting },
  );
}
