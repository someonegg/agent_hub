import type { IncomingMessage } from "node:http";

export function isSameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  const scheme = "encrypted" in request.socket && request.socket.encrypted ? "https" : "http";
  return origin === `${scheme}://${request.headers.host}`;
}

export function parseHttpOrigin(value: string): URL | null {
  if (!/^https?:\/\/[^/@?#\s\\]+\/?$/i.test(value)) return null;
  const url = URL.parse(value);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  return url;
}
