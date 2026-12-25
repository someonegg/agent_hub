import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { MAX_UPLOAD_BYTES } from "../../shared/uploads";

import { type PlainMessageKey, t } from "../i18n";
import { RequestError } from "./RequestError";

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
    // "copy" overwrites the bitmap: source-over would keep old bars and the
    // scrolling waveform would accumulate into a solid rectangle.
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(canvas, -6, 0);
    ctx.globalCompositeOperation = "source-over";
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
  mode = "attach",
  disabled,
  uploadProgress,
  error = null,
  errorSummary = "uploadFailed",
  onUpload,
  onClose,
}: {
  format: (typeof formats)[number];
  mode?: "attach" | "send";
  disabled: boolean;
  uploadProgress: string | null;
  error?: unknown;
  errorSummary?: PlainMessageKey;
  onUpload: (file: File) => Promise<boolean>;
  onClose: () => void;
}) {
  useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const mounted = useRef(true);
  const sendOnStop = useRef(false);
  const callbacks = useRef({ onUpload, onClose });
  callbacks.current = { onUpload, onClose };
  const [attempt, retry] = useState(0);
  const [phase, setPhase] = useState<Phase>("requesting");
  const [failure, setFailure] = useState<Failure>("recordFailed");
  const [seconds, setSeconds] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [clip, setClip] = useState<{ file: File; url: string }>();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    mounted.current = true;
    return () => {
      mounted.current = false;
      element.close();
    };
  }, []);
  const submitClip = async (file: File) => {
    setUploadFailed(false);
    setSubmitting(true);
    try {
      const ok = await callbacks.current.onUpload(file);
      if (!mounted.current) return;
      if (ok) callbacks.current.onClose();
      else setUploadFailed(true);
    } catch {
      if (mounted.current) setUploadFailed(true);
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  };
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
      media.onstop = () => {
        release();
        if (disposed) return;
        if (!size) {
          fail("recordFailed");
          return;
        }
        const type = (media.mimeType || format.mime).split(";")[0]!.trim().toLowerCase();
        const ext =
          formats.find(({ mime }) => mime.split(";")[0] === type)?.extension ?? format.extension;
        const file = new File(chunks, `recording-${Date.now()}.${ext}`, { type });
        url = URL.createObjectURL(file);
        const shouldSend = sendOnStop.current;
        sendOnStop.current = false;
        setClip({ file, url });
        setPhase("ready");
        if (shouldSend) void submitClip(file);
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
  const busy = submitting || !!uploadProgress;
  const title = t(mode === "send" ? "voiceInstruction" : "recordAudio");
  function stopRecording(send: boolean) {
    const media = recorder.current;
    if (!media || media.state === "inactive") return;
    sendOnStop.current = send;
    setPhase("processing");
    media.stop();
  }
  function cancel() {
    if (busy) return;
    onClose();
  }
  return (
    <dialog
      className="audio-recorder"
      aria-label={title}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <strong data-phase={phase}>
        {title} · {formatTime(seconds)} / {formatTime(maxDurationMs / 1000)}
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
        <p role="alert">
          {error ? <RequestError error={error} summary={errorSummary} /> : t("uploadFailed")}
        </p>
      ) : null}
      <div>
        <button type="button" disabled={busy} onClick={cancel}>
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
            <button type="button" onClick={() => stopRecording(false)}>
              {t("stopRecording")}
            </button>
            {mode === "send" ? (
              <button type="button" disabled={disabled || busy} onClick={() => stopRecording(true)}>
                {t("send")}
              </button>
            ) : null}
          </>
        ) : null}
        {clip || phase === "failed" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              sendOnStop.current = false;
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
            disabled={disabled || busy}
            onClick={() => void submitClip(clip.file)}
          >
            {t(uploadFailed ? "retry" : mode === "send" ? "send" : "addRecording")}
          </button>
        ) : null}
      </div>
    </dialog>
  );
}
