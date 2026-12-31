import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { runSkillCommand } from "../../src/server/cli/skill.js";
import type * as versionModule from "../../src/server/version.js";
import { createTempDirectory } from "../helpers/temp-directories.js";

let packageRootOverride: (() => Promise<string>) | null = null;

vi.mock("../../src/server/version.js", async (importOriginal) => {
  const actual = await importOriginal<typeof versionModule>();
  return {
    ...actual,
    packageRoot: () => (packageRootOverride ? packageRootOverride() : actual.packageRoot()),
  };
});

describe("skill CLI command", () => {
  it("prints usage for empty args or --help and rejects invalid arguments", async () => {
    const usage = "Usage: ahub-cli skill path <ahub-link | ahub-ctrl | ahub-task>";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await runSkillCommand([]);
    await runSkillCommand(["--help"]);
    expect(log.mock.calls).toEqual([[usage], [usage]]);

    for (const invalidArgs of [
      ["path"],
      ["path", "unknown-skill"],
      ["show", "ahub-link"],
      ["path", "ahub-link", "extra"],
    ]) {
      await expect(runSkillCommand(invalidArgs)).rejects.toMatchObject({
        code: "invalid_arguments",
      });
    }
  });

  it("prints bundled skill directories and reports missing package root or SKILL.md", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      for (const skill of ["ahub-link", "ahub-ctrl", "ahub-task"]) {
        await runSkillCommand(["path", skill]);
        expect(log).toHaveBeenLastCalledWith(
          expect.stringMatching(new RegExp(`skills[/\\\\]${skill}$`)),
        );
      }

      packageRootOverride = async () => {
        throw new Error("boom");
      };
      await expect(runSkillCommand(["path", "ahub-link"])).rejects.toMatchObject({
        code: "command_failed",
        message: "Cannot locate the Hub package",
      });

      const emptyRoot = await createTempDirectory("ahub-empty-skill-");
      await mkdir(join(emptyRoot, "skills", "ahub-link", "SKILL.md"), { recursive: true });
      packageRootOverride = async () => emptyRoot;
      await expect(runSkillCommand(["path", "ahub-link"])).rejects.toMatchObject({
        code: "command_failed",
        message: "Skill file is missing",
      });
    } finally {
      packageRootOverride = null;
    }
  });
});
