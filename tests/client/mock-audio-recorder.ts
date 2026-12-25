import { vi } from "vitest";

export function mockAudioRecorder() {
  const stop = vi.fn();
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal(
    "MediaRecorder",
    class {
      static isTypeSupported(type: string) {
        return type === "audio/webm;codecs=opus";
      }
      mimeType = "audio/webm;codecs=opus";
      state = "inactive";
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      onpause!: () => void;
      onresume!: () => void;
      pause() {
        this.state = "paused";
        this.onpause();
      }
      resume() {
        this.state = "recording";
        this.onresume();
      }
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable({ data: new Blob(["clip"]) });
        this.onstop();
      }
    },
  );
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  return { getUserMedia, stop };
}
