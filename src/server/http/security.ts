import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";

const APP_CSP =
  "default-src 'self'; base-uri 'none'; font-src 'self' data:; form-action 'none'; frame-ancestors 'none'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'";

const SANDBOX_CSP = "default-src 'none'; sandbox";

const BASE_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
} as const;

const CACHE_CONTROL = {
  noStore: "private, no-store",
  noCache: "no-cache",
  immutableAsset: "public, max-age=31536000, immutable",
  publicImage: "public, max-age=86400",
  privatePreview: "private, max-age=86400",
} as const;

const TRANSIENT_CONTENT_HEADERS = [
  "Content-Disposition",
  "Content-Encoding",
  "Accept-Ranges",
  "Content-Range",
  "ETag",
] as const;

export type ResponsePolicy =
  | { readonly kind: "app-document"; readonly request: IncomingMessage }
  | {
      readonly kind: "static-asset";
      readonly cache: "immutableAsset" | "publicImage" | "noCache";
    }
  | { readonly kind: "api" }
  | { readonly kind: "binary"; readonly preview: boolean; readonly sandbox?: boolean }
  | { readonly kind: "hosted-page" };

function appContentSecurityPolicy(request: IncomingMessage): string {
  const secure = "encrypted" in request.socket && request.socket.encrypted;
  const host = request.headers.host;
  // Explicit WebSocket sources are needed by browsers that do not map 'self' to ws/wss.
  if (host && /^[a-zA-Z0-9.:[\]-]+$/.test(host)) {
    return `${APP_CSP}; connect-src 'self' ${secure ? "wss" : "ws"}://${host}`;
  }
  return APP_CSP;
}

function applyBaseSecurityHeaders(response: ServerResponse): void {
  for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    response.setHeader(name, value);
  }
}

export function applyResponsePolicy(response: ServerResponse, policy: ResponsePolicy): void {
  applyBaseSecurityHeaders(response);
  switch (policy.kind) {
    case "app-document":
      response.setHeader("Content-Security-Policy", appContentSecurityPolicy(policy.request));
      response.setHeader("Cache-Control", CACHE_CONTROL.noStore);
      return;
    case "static-asset":
      response.removeHeader("Content-Security-Policy");
      response.setHeader("Cache-Control", CACHE_CONTROL[policy.cache]);
      return;
    case "binary":
      if (policy.sandbox ?? true) {
        response.setHeader("Content-Security-Policy", SANDBOX_CSP);
      } else {
        response.removeHeader("Content-Security-Policy");
      }
      response.setHeader(
        "Cache-Control",
        policy.preview ? CACHE_CONTROL.privatePreview : CACHE_CONTROL.noStore,
      );
      return;
    case "api":
    case "hosted-page":
      response.removeHeader("Content-Security-Policy");
      response.setHeader("Cache-Control", CACHE_CONTROL.noStore);
      return;
  }
}

export function applyFallbackBaseSecurityHeaders(headers: OutgoingHttpHeaders): void {
  const existing = new Set(
    Object.entries(headers)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key.toLowerCase()),
  );
  for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    const lower = name.toLowerCase();
    if (!existing.has(lower)) headers[lower] = value;
  }
}

export function resetTransientContentHeaders(response: ServerResponse): void {
  for (const name of TRANSIENT_CONTENT_HEADERS) {
    response.removeHeader(name);
  }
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
