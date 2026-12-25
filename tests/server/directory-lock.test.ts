import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { DirectoryLock } from "../../src/server/directory-lock.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

it("enforces live contention, unheld cleanup isolation, invalid owner rejection, and stale takeover", async () => {
  const root = await createTempDirectory("directory-lock-");
  const holder = new DirectoryLock(root, "lock");
  const contender = new DirectoryLock(root, "lock");

  expect(holder.acquire()).toBe(true);
  expect(contender.acquire()).toBe(false);
  // Closing an unheld contender must remove only its own attempt directory, leaving the active lock intact.
  contender.close();
  expect(existsSync(join(root, "lock"))).toBe(true);
  expect(readdirSync(root)).toEqual(["lock"]);
  holder.close();
  expect(readdirSync(root)).toEqual([]);

  // Invalid owner metadata must be rejected rather than silently reclaimed.
  const lockDir = join(root, "lock");
  for (const payload of [
    JSON.stringify({ pid: 0, token: "00000000-0000-4000-8000-000000000001" }),
    JSON.stringify({ pid: 1.5, token: "00000000-0000-4000-8000-000000000001" }),
    JSON.stringify({ pid: 999_999, token: "not-a-uuid" }),
  ]) {
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"), payload);
    const attempt = new DirectoryLock(root, "lock");
    try {
      expect(() => attempt.acquire(), payload).toThrow("Invalid directory lock owner");
    } finally {
      attempt.close();
    }
  }

  // Dead PID lock is moved to a permanent tombstone and cleanly taken over.
  const deadToken = "00000000-0000-4000-8000-000000000099";
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: 2_147_483_647, token: deadToken }),
  );
  const reclaimer = new DirectoryLock(root, "lock");
  try {
    expect(reclaimer.acquire()).toBe(true);
    expect(existsSync(join(root, `lock-dead-${deadToken}`))).toBe(true);
  } finally {
    reclaimer.close();
  }
});
