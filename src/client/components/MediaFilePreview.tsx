import { useEffect, useState } from "react";

import { t } from "../i18n";

interface MediaFilePreviewProps {
  kind: "audio" | "video";
  src: string;
  title: string;
}

export function MediaFilePreview({ kind, src, title }: MediaFilePreviewProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return <p role="alert">{t("unableToPreviewMedia")}</p>;
  }

  if (kind === "video") {
    return (
      <div className="file-preview-media file-preview-video-frame">
        <video
          className="file-preview-video"
          controls
          playsInline
          preload="metadata"
          src={src}
          aria-label={title}
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  return (
    <div className="file-preview-media file-preview-audio-frame">
      <audio
        className="file-preview-audio"
        controls
        preload="metadata"
        src={src}
        aria-label={title}
        onError={() => setFailed(true)}
      />
    </div>
  );
}
