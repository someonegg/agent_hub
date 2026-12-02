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
    const shapeClass = live ? "session-status-dot" : "session-status-icon";
    return (
      <span
        className={`session-status ${shapeClass} ${statusClass}`}
        role="img"
        aria-label={label}
        title={label}
      >
        {!live && (
          <svg
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="1.75" y="2.5" width="12.5" height="3" rx="0.75" />
            <path d="M2.75 5.5v7.25a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1V5.5" />
            <path d="M6.25 8.75h3.5" />
          </svg>
        )}
      </span>
    );
  }
  return <span className={`session-status ${statusClass}`}>{label}</span>;
}
