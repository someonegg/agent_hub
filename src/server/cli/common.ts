import { CommandError } from "./command-error.js";

const DEFAULT_HUB_URL = "http://127.0.0.1:4173";

export function parseTimeoutSeconds(value: string | undefined, defaultSeconds: number): number {
  const seconds = value === undefined ? defaultSeconds : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds * 1000 > 2_147_483_647)
    throw new CommandError(
      "invalid_arguments",
      "timeout must be a positive number of seconds within the supported range",
    );
  return seconds;
}

export function parseOriginUrl(value: string | undefined, environmentUrl?: string): URL {
  let base: URL;
  try {
    base = new URL(value ?? environmentUrl ?? DEFAULT_HUB_URL);
  } catch (error) {
    throw new CommandError(
      "invalid_arguments",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (base.protocol !== "http:" && base.protocol !== "https:")
    throw new CommandError("invalid_arguments", "Only HTTP and HTTPS URLs are supported");
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/")
    throw new CommandError("invalid_arguments", "URL must contain only an HTTP or HTTPS origin");
  return base;
}

export function createInterruptController() {
  const abort = new AbortController();
  const interrupt = () => abort.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  return {
    abort,
    dispose() {
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
    },
  };
}
