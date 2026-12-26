import { browserStorage } from "./browser-storage";

const key = (sessionId: string) => `ahub.composer-expanded.${sessionId}`;

export function getSessionComposerExpanded(sessionId: string): boolean {
  return browserStorage.getItem(key(sessionId)) === "true";
}

export function setSessionComposerExpanded(sessionId: string, expanded: boolean) {
  browserStorage.setItem(key(sessionId), String(expanded));
}
