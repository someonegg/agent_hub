import { stat } from "node:fs/promises";
import { join } from "node:path";

import { packageRoot } from "../version.js";
import { CommandError } from "./command-error.js";

const bundledSkills = ["ahub-link", "ahub-ctrl", "ahub-task"];
const usage = `Usage: ahub-cli skill path <${bundledSkills.join(" | ")}>`;

export async function runSkillCommand(args: string[]): Promise<void> {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) {
    console.log(usage);
    return;
  }
  const [command, skill] = args;
  if (args.length !== 2 || command !== "path" || !skill || !bundledSkills.includes(skill))
    throw new CommandError("invalid_arguments", usage);

  let root: string;
  try {
    root = await packageRoot();
  } catch {
    throw new CommandError("command_failed", "Cannot locate the Hub package");
  }
  const path = join(root, "skills", skill);
  if (!(await stat(join(path, "SKILL.md"))).isFile())
    throw new CommandError("command_failed", "Skill file is missing");
  console.log(path);
}
