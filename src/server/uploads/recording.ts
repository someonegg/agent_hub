import { parse } from "node:path";
import { setImmediate } from "node:timers/promises";

import { MAX_UPLOAD_BYTES } from "../../shared/uploads.js";

export async function normalizeRecording(filename: string, data: Uint8Array) {
  const {
    Input,
    BufferSource,
    WEBM,
    MP4,
    OGG,
    EncodedAudioPacketSource,
    Output,
    WebMOutputFormat,
    Mp4OutputFormat,
    BufferTarget,
    EncodedPacketSink,
  } = await import("mediabunny");
  const input = new Input({ formats: [WEBM, MP4, OGG], source: new BufferSource(data) });
  try {
    const tracks = await input.getTracks();
    const track = tracks[0];
    if (tracks.length !== 1 || !track?.isAudioTrack()) return null;
    const codec = await track.getCodec();
    if (codec !== "opus" && codec !== "aac") return null;
    const decoderConfig = await track.getDecoderConfig();
    if (!decoderConfig) return null;
    const opus = codec === "opus";
    const source = new EncodedAudioPacketSource(codec);
    const output = new Output({
      format: opus ? new WebMOutputFormat() : new Mp4OutputFormat(),
      target: new BufferTarget(),
    });
    output.addAudioTrack(source);
    await output.start();
    let count = 0;
    for await (const packet of new EncodedPacketSink(track).packets()) {
      // Yield to other sessions while copying long recordings.
      if (++count % 1024 === 0) await setImmediate();
      await source.add(packet, { decoderConfig });
    }
    if (!count) return null;
    await output.finalize();
    const result = output.target.buffer;
    if (!result?.byteLength || result.byteLength > MAX_UPLOAD_BYTES) return null;
    return {
      filename: (parse(filename).name || "recording") + (opus ? ".weba" : ".m4a"),
      type: opus ? "audio/webm" : "audio/mp4",
      data: new Uint8Array(result),
    };
  } finally {
    input.dispose();
  }
}
