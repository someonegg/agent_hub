import { useTranslation } from "react-i18next";

import type { UploadAttachment } from "../../shared/uploads";

import { t } from "../i18n";
import { downloadLinkProps } from "../ios-standalone";

export function UploadDownload({ item, href }: { item: UploadAttachment; href: string }) {
  useTranslation();
  return <a {...downloadLinkProps(href, item.filename)}>{t("download")}</a>;
}
