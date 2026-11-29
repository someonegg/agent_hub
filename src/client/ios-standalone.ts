import type { MouseEvent } from "react";

import { t } from "./i18n";

const activeDownloads = new WeakSet<HTMLAnchorElement>();

export function isIOSStandalone(): boolean {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return (
    ios &&
    ((navigator as Navigator & { standalone?: boolean }).standalone === true ||
      window.matchMedia?.("(display-mode: standalone)").matches === true)
  );
}

export function iosStandaloneDownloadProps(href: string, filename: string) {
  return {
    href,
    async onClick(event: MouseEvent<HTMLAnchorElement>) {
      event.preventDefault();
      const anchor = event.currentTarget;
      if (activeDownloads.has(anchor)) return;
      activeDownloads.add(anchor);
      anchor.setAttribute("aria-busy", "true");
      try {
        const response = await fetch(href, { credentials: "same-origin" });
        if (!response.ok) throw new Error(`Download failed (${response.status})`);

        const link = document.createElement("a");
        link.hidden = true;
        link.download = filename;
        const blobUrl = URL.createObjectURL(await response.blob());
        link.href = blobUrl;
        try {
          document.body.append(link);
          link.click();
        } finally {
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
        }
      } catch {
        window.alert(t("unableToLoadFile"));
      } finally {
        anchor.removeAttribute("aria-busy");
        activeDownloads.delete(anchor);
      }
    },
  };
}

export function downloadLinkProps(href: string, filename: string) {
  return isIOSStandalone()
    ? iosStandaloneDownloadProps(href, filename)
    : { href, download: filename };
}
