import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { resolve } from "node:path";

import {
  isHostingPagePath,
  isWorkspaceEntryAlias,
  parseUploadsPath,
  parseUploadViewPath,
  parseWorkspacePath,
  WORKSPACE_HOME,
} from "./src/shared/workspace-path.js";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "session-page-route",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const { pathname, search } = new URL(request.url ?? "/", "http://localhost");
          if (
            isWorkspaceEntryAlias(pathname) &&
            (request.method === "GET" || request.method === "HEAD")
          ) {
            response.writeHead(302, { Location: WORKSPACE_HOME + search });
            response.end();
            return;
          }
          const workspace = parseWorkspacePath(pathname);
          const uploads = parseUploadsPath(pathname);
          const uploadView = parseUploadViewPath(pathname);
          if (
            (uploads && !uploads.node) ||
            (uploadView && !uploadView.node) ||
            isHostingPagePath(pathname) ||
            (workspace && !workspace.node)
          ) {
            request.url = `/index.html${(request.url ?? "").slice(pathname.length)}`;
          }
          next();
        });
      },
    },
  ],
  appType: "mpa",
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
  },
});
