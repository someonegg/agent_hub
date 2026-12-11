import { useEffect, useState } from "react";

import { t } from "../i18n";

interface MediaFilePreviewProps {
  kind: "audio" | "video" | "image";
  src: string;
  title: string;
}

export function MediaFilePreview({ kind, src, title }: MediaFilePreviewProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <p role="alert">{t(kind === "image" ? "unableToPreviewImage" : "unableToPreviewMedia")}</p>
    );
  }

  if (kind === "image") {
    return (
      <img className="file-preview-image" src={src} alt={title} onError={() => setFailed(true)} />
    );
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
