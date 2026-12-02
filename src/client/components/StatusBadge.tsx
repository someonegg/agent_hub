import { useTranslation } from "react-i18next";

import type { SessionStatus } from "../../shared/domain";

import { t } from "../i18n";
export function StatusBadge({
  status,
  compact = false,
}: {
  status: SessionStatus;
  compact?: boolean;
}) {
  useTranslation();
  if (status === "normal") return null;
  const live = status === "live";
  const label = t(live ? "live" : "archived");
  const statusClass = live ? "live-label" : "archive-label";
  if (compact) {
    return (
      <span
        className={`session-status session-status-dot ${statusClass}`}
        role="img"
        aria-label={label}
        title={label}
      />
    );
  }
  return <span className={`session-status ${statusClass}`}>{label}</span>;
}
