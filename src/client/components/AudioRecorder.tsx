import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import fixWebmDuration from "fix-webm-duration";

import { MAX_UPLOAD_BYTES } from "../../shared/uploads";

import { t } from "../i18n";

const maxDurationMs = 6 * 60 * 1000;
const formats = [
  { mime: "audio/webm;codecs=opus", extension: "weba" },
  { mime: "audio/mp4", extension: "m4a" },
  { mime: "audio/ogg;codecs=opus", extension: "ogg" },
];

export function recordingFormat() {
  if (
    !window.isSecureContext ||
    !navigator.mediaDevices?.getUserMedia ||
    !window.MediaRecorder?.isTypeSupported
  )
    return;
  return formats.find(({ mime }) => MediaRecorder.isTypeSupported(mime));
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function visualize(media: MediaRecorder, canvas: HTMLCanvasElement) {
  if (!window.AudioContext) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const context = new AudioContext();
  void context.resume();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(media.stream).connect(analyser);
  analyser.fftSize = 512;
  const samples = new Uint8Array(analyser.fftSize);
  ctx.fillStyle = getComputedStyle(canvas).color;
  const timer = setInterval(() => {
    if (media.state !== "recording") return;
    analyser.getByteTimeDomainData(samples);
    let peak = 0;
    for (const value of samples) peak = Math.max(peak, Math.abs(value - 128));
    const height = Math.max(2, Math.min(canvas.height, peak * 2));
    ctx.drawImage(canvas, -6, 0);
    ctx.clearRect(canvas.width - 6, 0, 6, canvas.height);
    ctx.fillRect(canvas.width - 5, (canvas.height - height) / 2, 4, height);
  }, 75);
  return () => {
    clearInterval(timer);
    void context.close();
  };
}

type Phase = "requesting" | "recording" | "paused" | "processing" | "ready" | "failed";
type Failure = "micDenied" | "recordFailed" | "recordTooLarge";

export function AudioRecorder({
  format,
  disabled,
  uploadProgress,
  onUpload,
  onClose,
}: {
  format: (typeof formats)[number];
  disabled: boolean;
  uploadProgress: string | null;
  onUpload: (file: File) => Promise<boolean>;
  onClose: () => void;
}) {
  useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [attempt, retry] = useState(0);
  const [phase, setPhase] = useState<Phase>("requesting");
  const [failure, setFailure] = useState<Failure>("recordFailed");
  const [seconds, setSeconds] = useState(0);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [clip, setClip] = useState<{ file: File; url: string }>();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (phase === "requesting" || phase === "failed") return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
    };
  }, [phase]);
  useEffect(() => {
    let disposed = false;
    let stream: MediaStream | undefined;
    let url: string | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopVisualization: (() => void) | undefined;
    const chunks: Blob[] = [];
    let size = 0;
    function release() {
      clearInterval(timer);
      clearTimeout(deadline);
      stopVisualization?.();
      stopVisualization = undefined;
      const media = recorder.current;
      recorder.current = null;
      if (media && media.state !== "inactive") media.stop();
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
    }
    function fail(reason: Failure) {
      if (disposed) return;
      disposed = true;
      release();
      setFailure(reason);
      setPhase("failed");
    }
    async function start() {
      // Skip the discarded first effect in React StrictMode.
      await Promise.resolve();
      if (disposed) return;
      const input = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (disposed) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      const media = new MediaRecorder(input, { mimeType: format.mime, audioBitsPerSecond: 64000 });
      recorder.current = media;
      let elapsed = 0;
      let since: number | null = performance.now();
      function activeDuration() {
        return Math.min(maxDurationMs, elapsed + (since === null ? 0 : performance.now() - since));
      }
      function tick() {
        setSeconds(Math.floor(activeDuration() / 1000));
      }
      function beginSegment() {
        deadline = setTimeout(() => {
          if (media.state === "recording") {
            setSeconds(maxDurationMs / 1000);
            setPhase("processing");
            media.stop();
          }
        }, maxDurationMs - elapsed);
        setPhase("recording");
      }
      media.onpause = () => {
        clearTimeout(deadline);
        elapsed = activeDuration();
        since = null;
        setPhase("paused");
      };
      media.onresume = () => {
        since = performance.now();
        beginSegment();
      };
      media.ondataavailable = ({ data }) => {
        if (disposed) return;
        size += data.size;
        if (size > MAX_UPLOAD_BYTES) {
          fail("recordTooLarge");
          return;
        }
        chunks.push(data);
      };
      media.onerror = () => fail("recordFailed");
      media.onstop = async () => {
        const duration = activeDuration();
        release();
        if (disposed) return;
        if (!size) {
          fail("recordFailed");
          return;
        }
        const type = (media.mimeType || format.mime).split(";")[0]!.trim().toLowerCase();
        const ext =
          formats.find(({ mime }) => mime.split(";")[0] === type)?.extension ?? format.extension;
        let blob = new Blob(chunks, { type });
        if (type === "audio/webm" && duration > 0) {
          setPhase("processing");
          const fixed = await fixWebmDuration(blob, duration, { logger: false }).catch(() => blob);
          if (disposed) return;
          if (fixed.size > 0 && fixed.size <= MAX_UPLOAD_BYTES) blob = fixed;
        }
        const file = new File([blob], `recording-${Date.now()}.${ext}`, { type });
        url = URL.createObjectURL(file);
        setClip({ file, url });
        setPhase("ready");
      };
      media.start(1000);
      beginSegment();
      timer = setInterval(tick, 200);
      if (canvas.current) stopVisualization = visualize(media, canvas.current);
    }
    void start().catch((error) =>
      fail(error?.name === "NotAllowedError" ? "micDenied" : "recordFailed"),
    );
    return () => {
      disposed = true;
      release();
      if (url) URL.revokeObjectURL(url);
    };
  }, [format, attempt]);
  const active = phase === "recording" || phase === "paused";
  function cancel() {
    if (uploadProgress) return;
    onClose();
  }
  return (
    <dialog
      className="audio-recorder"
      aria-label={t("recordAudio")}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <strong data-phase={phase}>
        {t("recordAudio")} · {formatTime(seconds)} / {formatTime(maxDurationMs / 1000)}
      </strong>
      <canvas
        width="300"
        height="48"
        ref={canvas}
        key={attempt}
        hidden={!active}
        aria-hidden="true"
      />
      {phase === "requesting" ? <p role="status">{t("requestMic")}</p> : null}
      {phase === "failed" ? <p role="alert">{t(failure)}</p> : null}
      {clip ? <audio src={clip.url} controls /> : null}
      {uploadProgress ? (
        <p role="status">{uploadProgress}</p>
      ) : uploadFailed ? (
        <p role="alert">{t("uploadFailed")}</p>
      ) : null}
      <div>
        <button type="button" disabled={!!uploadProgress} onClick={cancel}>
          {t("cancel")}
        </button>
        {active ? (
          <>
            <button
              type="button"
              onClick={() => {
                const media = recorder.current;
                if (media?.state === "recording") media.pause();
                else if (media?.state === "paused") media.resume();
              }}
            >
              {t(phase === "paused" ? "resumeRecording" : "pauseRecording")}
            </button>
            <button
              type="button"
              onClick={() => {
                const media = recorder.current;
                if (media && media.state !== "inactive") {
                  setPhase("processing");
                  media.stop();
                }
              }}
            >
              {t("stopRecording")}
            </button>
          </>
        ) : null}
        {clip || phase === "failed" ? (
          <button
            type="button"
            disabled={!!uploadProgress}
            onClick={() => {
              setUploadFailed(false);
              setClip(undefined);
              setSeconds(0);
              setPhase("requesting");
              retry(attempt + 1);
            }}
          >
            {t("recordAgain")}
          </button>
        ) : null}
        {clip ? (
          <button
            type="button"
            disabled={disabled}
            onClick={async () => {
              setUploadFailed(false);
              if (await onUpload(clip.file)) onClose();
              else setUploadFailed(true);
            }}
          >
            {t(uploadFailed ? "retry" : "addRecording")}
          </button>
        ) : null}
      </div>
    </dialog>
  );
}
