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

const waveformMinDb = -50;
const waveformMaxDb = -4;
const waveformCurve = 1.15;
const waveformAttack = 0.65;
const waveformRelease = 0.3;
const waveformStepMs = 60;
const waveformBarWidth = 3;
const waveformBarGap = 3;
const waveformBarPitch = waveformBarWidth + waveformBarGap;
const waveformPaddingY = 4;
const waveformMinBarHeight = 3;

export function computeRms(samples: ArrayLike<number>) {
  if (!samples.length) return 0;
  let sumSquares = 0;
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples.length);
}

export function mapRmsToLevel(rms: number) {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  const normalized = Math.max(
    0,
    Math.min(1, (db - waveformMinDb) / (waveformMaxDb - waveformMinDb)),
  );
  return Math.pow(normalized, waveformCurve);
}

export function smoothWaveformLevel(previous: number, next: number) {
  const factor = next > previous ? waveformAttack : waveformRelease;
  return previous + (next - previous) * factor;
}

export interface WaveformVisualizer {
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

export function visualize(
  media: MediaRecorder,
  canvas: HTMLCanvasElement,
): WaveformVisualizer | undefined {
  if (!window.AudioContext) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const context = new AudioContext();
  void context.resume();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(media.stream).connect(analyser);
  analyser.fftSize = 1024;
  const samples = new Float32Array(analyser.fftSize);
  const bars: number[] = [];
  let smoothed = 0;
  let windowPeakRms = 0;
  let lastStepAt: number | null = null;
  let frameId: number | null = null;
  let disposed = false;

  const draw = () => {
    const cssWidth = canvas.clientWidth || 300;
    const cssHeight = canvas.clientHeight || 48;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(cssHeight * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const maxBars = Math.max(1, Math.floor((cssWidth + waveformBarGap) / waveformBarPitch));
    if (bars.length > maxBars) bars.splice(0, bars.length - maxBars);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.fillStyle = getComputedStyle(canvas).color;

    const usableHeight = Math.max(waveformMinBarHeight, cssHeight - waveformPaddingY * 2);
    const radius = waveformBarWidth / 2;
    for (let index = 0; index < bars.length; index++) {
      const level = bars[index]!;
      const barHeight = waveformMinBarHeight + level * (usableHeight - waveformMinBarHeight);
      const x = cssWidth - waveformBarWidth - (bars.length - 1 - index) * waveformBarPitch;
      const y = (cssHeight - barHeight) / 2;
      if (typeof ctx.roundRect === "function") {
        ctx.beginPath();
        ctx.roundRect(x, y, waveformBarWidth, barHeight, radius);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, waveformBarWidth, barHeight);
      }
    }
  };

  function resetWindow() {
    lastStepAt = null;
    windowPeakRms = 0;
  }

  function cancelFrame() {
    if (frameId !== null) {
      cancelAnimationFrame(frameId);
      frameId = null;
    }
  }

  function schedule() {
    if (disposed || frameId !== null) return;
    frameId = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    frameId = null;
    if (disposed || media.state !== "recording") {
      resetWindow();
      return;
    }
    if (lastStepAt === null) lastStepAt = now;
    analyser.getFloatTimeDomainData(samples);
    const rms = computeRms(samples);
    if (Number.isFinite(rms)) windowPeakRms = Math.max(windowPeakRms, rms);
    if (now - lastStepAt >= waveformStepMs) {
      lastStepAt = now - lastStepAt > waveformStepMs * 3 ? now : lastStepAt + waveformStepMs;
      smoothed = smoothWaveformLevel(smoothed, mapRmsToLevel(windowPeakRms));
      windowPeakRms = 0;
      bars.push(smoothed);
      draw();
    }
    schedule();
  }

  schedule();
  return {
    pause() {
      cancelFrame();
      resetWindow();
    },
    resume() {
      if (disposed) return;
      resetWindow();
      schedule();
    },
    stop() {
      disposed = true;
      cancelFrame();
      void context.close();
    },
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
    let visualization: WaveformVisualizer | undefined;
    const chunks: Blob[] = [];
    let size = 0;
    function release() {
      clearInterval(timer);
      clearTimeout(deadline);
      visualization?.stop();
      visualization = undefined;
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
        visualization?.pause();
        setPhase("paused");
      };
      media.onresume = () => {
        since = performance.now();
        beginSegment();
        visualization?.resume();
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
      if (canvas.current) visualization = visualize(media, canvas.current);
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
