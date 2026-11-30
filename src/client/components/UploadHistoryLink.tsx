import { useTranslation } from "react-i18next";

import { t } from "../i18n";
import { nodePagePath } from "../node-path";

export function UploadHistoryLink({
  sessionId,
  className,
}: {
  sessionId: string;
  className?: string;
}) {
  useTranslation();
  return (
    <a
      className={className}
      href={nodePagePath(`/uploads/${encodeURIComponent(sessionId)}`)}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t("uploadHistory")}
    </a>
  );
}
