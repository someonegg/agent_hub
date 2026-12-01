import type { IncomingMessage, ServerResponse } from "node:http";

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; base-uri 'none'; font-src 'self' data:; form-action 'none'; frame-ancestors 'none'; img-src 'self' data: blob:; media-src 'self'; object-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
} as const;

export const SANDBOX_CSP = "default-src 'none'; sandbox";

export const CACHE_CONTROL = {
  noStore: "private, no-store",
  noCache: "no-cache",
  immutableAsset: "public, max-age=31536000, immutable",
  privatePreview: "private, max-age=86400",
} as const;

export function applySecurityHeaders(response: ServerResponse, request: IncomingMessage): void {
  const secure = "encrypted" in request.socket && request.socket.encrypted;
  const host = request.headers.host;
  // Explicit WebSocket sources are needed by browsers that do not map 'self' to ws/wss.
  if (host && /^[a-zA-Z0-9.:[\]-]+$/.test(host)) {
    response.setHeader(
      "Content-Security-Policy",
      `${SECURITY_HEADERS["Content-Security-Policy"]}; connect-src 'self' ${secure ? "wss" : "ws"}://${host}`,
    );
  }
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!response.hasHeader(name)) response.setHeader(name, value);
  }
}

export function applyApiHeaders(response: ServerResponse): void {
  response.removeHeader("Content-Security-Policy");
  response.setHeader("Cache-Control", CACHE_CONTROL.noStore);
}

export function applyBinaryContentHeaders(
  response: ServerResponse,
  options: { preview: boolean },
): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", SANDBOX_CSP);
  response.setHeader(
    "Cache-Control",
    options.preview ? CACHE_CONTROL.privatePreview : CACHE_CONTROL.noStore,
  );
}

export function contentDisposition(disposition: "attachment" | "inline", filename: string): string {
  const ascii =
    filename
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || "download";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
