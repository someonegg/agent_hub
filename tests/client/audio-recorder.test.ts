// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  computeRms,
  mapRmsToLevel,
  smoothWaveformLevel,
  visualize,
} from "../../src/client/components/AudioRecorder";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AudioRecorder waveform helpers", () => {
  it("computes RMS, maps perceptual dBFS levels safely, and smooths with faster attack than release", () => {
    const rmsCases = [
      { samples: [], expected: 0 },
      { samples: [0, 0, 0, 0], expected: 0 },
      { samples: [0.5, -0.5, 0.5, -0.5], expected: 0.5 },
      { samples: [0, 1, 0, -1], expected: Math.SQRT1_2 },
    ];
    for (const { samples, expected } of rmsCases) {
      expect(computeRms(samples)).toBeCloseTo(expected, 6);
    }

    for (const invalid of [0, -0.5, 0.002, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(mapRmsToLevel(invalid)).toBe(0);
    }
    const soft = mapRmsToLevel(0.01);
    const normal = mapRmsToLevel(0.08);
    const loud = mapRmsToLevel(0.2);
    const peak = mapRmsToLevel(0.65);
    expect(soft).toBeGreaterThan(0.1);
    expect(soft).toBeLessThan(normal);
    expect(normal).toBeGreaterThan(0.4);
    expect(normal).toBeLessThan(0.7);
    expect(loud).toBeGreaterThan(normal);
    expect(loud).toBeLessThan(0.9);
    expect(peak).toBe(1);

    const attackDelta = smoothWaveformLevel(0.2, 0.8) - 0.2;
    const releaseDelta = 0.8 - smoothWaveformLevel(0.8, 0.2);
    expect(attackDelta).toBeGreaterThan(releaseDelta);
    expect(smoothWaveformLevel(0.2, 0.8)).toBeLessThan(0.8);
    expect(smoothWaveformLevel(0.8, 0.2)).toBeGreaterThan(0.2);
  });

  it("renders DPR-scaled bars, trims history, supports fillRect fallback, pauses without spinning, and cleans up", () => {
    let nextSampleValue = 0.1;
    const close = vi.fn().mockResolvedValue(undefined);
    const connect = vi.fn();

    vi.stubGlobal("devicePixelRatio", 2);
    vi.stubGlobal(
      "AudioContext",
      class {
        resume = vi.fn().mockResolvedValue(undefined);
        close = close;
        createMediaStreamSource() {
          return { connect };
        }
        createAnalyser() {
          return {
            fftSize: 0,
            getFloatTimeDomainData(target: Float32Array) {
              target.fill(nextSampleValue);
            },
          };
        }
      },
    );

    let nextFrameId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    const cancelFrame = vi.fn((id: number) => {
      frames.delete(id);
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextFrameId++;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", cancelFrame);

    const runNextFrame = (now: number) => {
      const first = frames.entries().next().value;
      if (!first) return false;
      frames.delete(first[0]);
      first[1](now);
      return true;
    };

    const ctx = {
      fillStyle: "",
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn() as ReturnType<typeof vi.fn> | undefined,
      fill: vi.fn(),
      fillRect: vi.fn(),
    };

    const canvas = document.createElement("canvas");
    Object.defineProperty(canvas, "clientWidth", { value: 15, configurable: true });
    Object.defineProperty(canvas, "clientHeight", { value: 48, configurable: true });
    vi.spyOn(canvas, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    const media = { state: "recording", stream: {} } as unknown as MediaRecorder;
    const visualizer = visualize(media, canvas);
    expect(visualizer).toBeDefined();
    expect(connect).toHaveBeenCalledTimes(1);

    // Step 1 (0ms -> 60ms) with a non-finite frame in between should still draw a finite bar.
    expect(runNextFrame(0)).toBe(true);
    nextSampleValue = Number.NaN;
    expect(runNextFrame(30)).toBe(true);
    nextSampleValue = 0.1;
    expect(runNextFrame(60)).toBe(true);
    expect(canvas.width).toBe(30);
    expect(canvas.height).toBe(96);
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(ctx.roundRect).toHaveBeenCalledTimes(1);
    const [, , , firstHeight] = ctx.roundRect!.mock.calls[0]!;
    expect(Number.isFinite(firstHeight)).toBe(true);
    expect(firstHeight).toBeGreaterThan(3);

    // Push 3 more bars: cssWidth=15 fits at most floor((15+3)/6) = 3 bars.
    expect(runNextFrame(120)).toBe(true);
    expect(runNextFrame(180)).toBe(true);
    ctx.roundRect!.mockClear();
    expect(runNextFrame(240)).toBe(true);
    expect(ctx.roundRect).toHaveBeenCalledTimes(3);

    // Pause cancels scheduled rAF and stops spinning until resumed.
    visualizer!.pause();
    expect(cancelFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);

    // Remove roundRect to exercise fillRect fallback after resume.
    ctx.roundRect = undefined;
    visualizer!.resume();
    expect(frames.size).toBe(1);
    expect(runNextFrame(500)).toBe(true);
    expect(runNextFrame(560)).toBe(true);
    expect(ctx.fillRect).toHaveBeenCalledTimes(3);

    // Stop cancels pending frame and closes AudioContext.
    visualizer!.stop();
    expect(frames.size).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
