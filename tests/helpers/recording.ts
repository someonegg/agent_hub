import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  Mp4OutputFormat,
  Output,
  type OutputFormat,
} from "mediabunny";

export async function recordingSample(format: OutputFormat) {
  const aac = format instanceof Mp4OutputFormat;
  const source = new EncodedAudioPacketSource(aac ? "aac" : "opus");
  const output = new Output({ format, target: new BufferTarget() });
  output.addAudioTrack(source);
  await output.start();
  const duration = aac ? 1024 / 48000 : 0.02;
  const data = Buffer.from(aac ? "01402280a34e" : "f8fffe", "hex");
  const decoderConfig = {
    codec: aac ? "mp4a.40.2" : "opus",
    description: Uint8Array.from(
      Buffer.from(aac ? "1188" : "4f707573486561640101000080bb0000000000", "hex"),
    ),
    numberOfChannels: 1,
    sampleRate: 48000,
  };
  for (let i = 0; i < 3; i++) {
    await source.add(new EncodedPacket(data, "key", i * duration, duration), { decoderConfig });
  }
  await output.finalize();
  return { bytes: new Uint8Array(output.target.buffer!), data, duration };
}
