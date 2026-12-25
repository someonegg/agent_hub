import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  appendClaudeRecords,
  type ClaudeState,
} from "../../src/server/adapters/claude/session-normalizer.js";
import {
  CheckpointedJsonlDecoder,
  normalizeDecoderDiagnostics,
} from "../../src/server/adapters/shared/jsonl-decoder.js";
import { MAX_SESSION_DIAGNOSTICS } from "../../src/server/adapters/shared/limits.js";
import { createTempDirectory } from "./temp-directories.js";

export async function appendClaudeLines(previous: ClaudeState, lines: readonly string[]) {
  const path = join(await createTempDirectory("claude-normalizer-"), "records.jsonl");
  await writeFile(path, "\n".repeat(previous.line) + (lines.length ? lines.join("\n") + "\n" : ""));
  const decoded = await new CheckpointedJsonlDecoder().decode({ path });
  const diagnostics = [
    ...previous.decoderDiagnostics,
    ...normalizeDecoderDiagnostics(decoded.diagnostics),
  ].slice(0, MAX_SESSION_DIAGNOSTICS);
  return {
    ...appendClaudeRecords(previous, decoded.records, diagnostics),
    line: previous.line + lines.length,
  };
}
