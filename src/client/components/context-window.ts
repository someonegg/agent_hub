import type { SessionContextWindow } from "../../shared/domain";

import { formatNumber, t } from "../i18n";

export function formatContextWindowCompact({ currentTokens }: SessionContextWindow): string {
  if (currentTokens < 1_000) return String(currentTokens);
  const [divisor, wholeAt, unit] =
    currentTokens < 1_000_000 ? [1_000, 100_000, "k"] : [1_000_000, 10_000_000, "M"];
  return `${(currentTokens / divisor).toFixed(currentTokens >= wholeAt ? 0 : 1).replace(/\.0$/, "")}${unit}`;
}

export function formatContextWindowDetail(contextWindow: SessionContextWindow): string {
  const current = formatNumber(contextWindow.currentTokens);
  if (contextWindow.maxTokens === null || contextWindow.maxTokens <= 0) {
    return t("contextTokens", { count: current });
  }
  const max = formatNumber(contextWindow.maxTokens);
  const percent = Math.round((contextWindow.currentTokens / contextWindow.maxTokens) * 100);
  return t("contextTokensWithLimit", { current, max, percent });
}
