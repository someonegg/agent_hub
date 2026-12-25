import { resolve } from "node:path";

import { createServer } from "vite";
import { expect, it } from "vitest";

it("serves diff, session, upload history and artifact pages directly while preserving queries", async () => {
  const server = await createServer({
    configFile: resolve("vite.config.ts"),
    server: { port: 0, strictPort: false, watch: null },
  });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const origin = `http://127.0.0.1:${address.port}`;
    const sessionId = "12345678-1234-1234-1234-123456789abc";
    const query = "?mode=preview&tag=a%2Fb&tag=c+d";
    for (const path of [
      "/diffs/12345678-1234-4234-8234-123456789abc",
      "/files/12345678-1234-4234-8234-123456789abc/view",
      `/app/sessions/${sessionId}`,
      `/uploads/${sessionId}`,
      `/uploads/${sessionId}/12345678-1234-4234-8234-123456789abc/view`,
      "/artifacts",
      "/app/",
    ]) {
      const response = await fetch(origin + path + query);
      expect(response.status).toBe(200);
      expect(response.url).toBe(origin + path + query);
      expect(await response.text()).toContain("/src/client/main.tsx");
    }
    for (const alias of ["/", "/index.html", "/app"]) {
      const redirect = await fetch(origin + alias + "?mode=test", { redirect: "manual" });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("/app/?mode=test");
    }
    for (const path of [
      `/sessions/${sessionId}`,
      `/app/sessions/${sessionId}/uploads`,
      "/diffs/invalid",
      "/files/invalid/view",
    ]) {
      expect((await fetch(origin + path)).status).toBe(404);
    }
  } finally {
    await server.close();
  }
});
