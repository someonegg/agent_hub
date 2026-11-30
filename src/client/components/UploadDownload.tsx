import { useTranslation } from "react-i18next";

import type { UploadAttachment } from "../../shared/uploads";

import { t } from "../i18n";

export function UploadDownload({ item, href }: { item: UploadAttachment; href: string }) {
  useTranslation();
  return (
    <a href={href} download={item.filename}>
      {t("download")}
    </a>
  );
}
