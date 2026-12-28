import {
  BufferSource,
  EncodedPacketSink,
  Input,
  MP4,
  Mp4OutputFormat,
  OGG,
  OggOutputFormat,
  WEBM,
  WebMOutputFormat,
} from "mediabunny";
import { expect, it } from "vitest";

import { normalizeRecording } from "../../src/server/uploads/recording.js";
import { recordingSample } from "../helpers/recording.js";

it("finalizes recorded audio with the expected duration and preserves encoded packets", async () => {
  for (const format of [
    new WebMOutputFormat({ appendOnly: true }),
    new OggOutputFormat(),
    new Mp4OutputFormat({ fastStart: "fragmented" }),
  ]) {
    const aac = format instanceof Mp4OutputFormat;
    const { bytes, data, duration } = await recordingSample(format);
    if (!(format instanceof OggOutputFormat)) {
      const raw = new Input({ formats: [aac ? MP4 : WEBM], source: new BufferSource(bytes) });
      try {
        expect(await raw.getDurationFromMetadata()).toBeNull();
      } finally {
        raw.dispose();
      }
    }
    const result = await normalizeRecording("clip" + format.fileExtension, bytes);
    expect(result?.type).toBe(aac ? "audio/mp4" : "audio/ogg");
    expect(result?.filename).toBe(aac ? "clip.m4a" : "clip.ogg");
    const fallback = await normalizeRecording("/", bytes);
    expect(fallback?.filename).toBe(aac ? "recording.m4a" : "recording.ogg");
    const input = new Input({
      formats: [aac ? MP4 : OGG],
      source: new BufferSource(result!.data),
    });
    try {
      const seconds = aac ? await input.getDurationFromMetadata() : await input.computeDuration();
      expect(seconds).toBeCloseTo(duration * 3, 3);
      const track = await input.getPrimaryAudioTrack();
      const packets = [];
      for await (const packet of new EncodedPacketSink(track!).packets())
        packets.push(Buffer.from(packet.data));
      expect(packets).toEqual([data, data, data]);
    } finally {
      input.dispose();
    }
  }
});
