import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { expect, it, vi } from "vitest";

import { CommandError } from "../../src/server/cli/command-error.js";
import {
  parseResourceArguments,
  runResourceCommand,
  validateResourcePublish,
} from "../../src/server/cli/resource.js";

const exec = promisify(execFile);
it("rejects invalid resource arguments", () => {
  for (const [resource, action, args] of [
    ["page", "list", ["--unknown"]],
    ["page", "list", ["--home-dir"]],
    ["diff", "publish", []],
    ["page", "nonsense", []],
  ] as const) {
    const context = JSON.stringify([resource, action, args]);
    expect(() => parseResourceArguments(resource, action, [...args]), context).toThrow(
      CommandError,
    );
    expect(() => parseResourceArguments(resource, action, [...args]), context).toThrow(
      expect.objectContaining({ code: "invalid_arguments" }),
    );
  }
});

it("wires resource errors to JSON output", async () => {
  const result = await exec(process.execPath, [
    "--import",
    "tsx",
    "src/server/cli/main.ts",
    "page",
    "list",
    "--unknown",
    "--json",
  ]).catch((error) => error);
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout).error.code).toBe("invalid_arguments");
});

// Check representative action policies directly; shared parsing rejects restricted options.
// The process smoke above owns JSON output wiring; cli-output owns stream formatting.
const invalidOptions = [
  { resource: "page", action: "list", option: "project" },
  { resource: "page", action: "delete", option: "name" },
  { resource: "diff", action: "publish", option: "project" },
  { resource: "diff", action: "publish", option: "filename" },
  { resource: "file", action: "publish", option: "project" },
  { resource: "file", action: "list", option: "filename" },
];
it("restricts resource options to their owning actions", () => {
  for (const { resource, action, option } of invalidOptions) {
    const args = [...(action === "list" ? [] : ["/missing-source"]), `--${option}`, "value"];
    expect(
      () => parseResourceArguments(resource, action, args),
      JSON.stringify([resource, action, option]),
    ).toThrow(`Option --${option} is not supported for ${resource} ${action}`);
    expect(
      () => parseResourceArguments(resource, action, args),
      JSON.stringify([resource, action, option]),
    ).toThrow(CommandError);
  }
});

it("accepts legal page, diff, and file options through publish, list and delete", async () => {
  for (const resource of ["page", "diff", "file"] as const) {
    const root = await mkdtemp(join(tmpdir(), "resource-cli-"));
    const agent = join(root, "agent");
    const source = join(root, "source");
    const runText = async (action: string, ...args: string[]) => {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((...parts) => {
        stdout.push(parts.map(String).join(" "));
      });
      const error = vi.spyOn(console, "error").mockImplementation((...parts) => {
        stderr.push(parts.map(String).join(" "));
      });
      try {
        await runResourceCommand(resource, action, [...args, "--home-dir", agent]);
      } finally {
        log.mockRestore();
        error.mockRestore();
      }
      expect(stderr, resource).toEqual([]);
      return stdout.length > 0 ? `${stdout.join("\n")}\n` : "";
    };
    const run = async (action: string, ...args: string[]) =>
      JSON.parse(await runText(action, ...args, "--json"));
    try {
      await mkdir(source);
      await writeFile(join(source, "index.html"), "<h1>Test</h1>");
      const file = join(root, "test.diff");
      await writeFile(file, "diff --git a/test b/test\n");
      const title = "Example\n中文👩🏽‍💻";
      const expectations = {
        page: {
          publishArgs: ["--project", root, "--name", "example"],
          header: /^ID +PROJECT +TITLE +URL$/,
          empty: "ID  PROJECT  TITLE  URL\nNo pages.\n",
        },
        file: {
          publishArgs: ["--filename", "archive.zip"],
          header: /^ID +FILENAME +SIZE +TITLE +URL$/,
          empty: "ID  FILENAME  SIZE  TITLE  URL\nNo files.\n",
        },
        diff: {
          publishArgs: [],
          header: /^ID +TITLE +URL$/,
          empty: "ID  TITLE  URL\nNo diffs.\n",
        },
      }[resource];
      const published = await run(
        "publish",
        resource === "page" ? source : file,
        ...expectations.publishArgs,
        "--title",
        title,
      );
      expect(published.title, resource).toBe(title);
      if (resource === "page") expect(published.name).toBe("example");
      if (resource === "file") expect(published.filename).toBe("archive.zip");
      expect(await run("list"), resource).toEqual([published]);
      // The output unit tests own Unicode cell widths; this smoke checks resource field wiring.
      const lines = (await runText("list")).trimEnd().split("\n");
      expect(lines, resource).toHaveLength(2);
      expect(lines[0], resource).toMatch(expectations.header);
      expect(lines[1], resource).toContain("Example 中文👩🏽‍💻");
      expect(lines[1]!.endsWith(published.url), resource).toBe(true);
      if (resource === "page") expect(lines[1]).toContain(root);
      if (resource === "file") expect(lines[1]).toContain("archive.zip");
      expect(await run("delete", published.id), resource).toEqual({
        id: published.id,
        deleted: true,
      });
      expect(await run("list"), resource).toEqual([]);
      expect(await runText("list"), resource).toBe(expectations.empty);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

it("preserves help before checking inapplicable options", () => {
  expect(
    parseResourceArguments("diff", "list", ["--project", "unused", "--help", "--json"]).help,
  ).toBe(true);
});

it("parses publication options and requires a project for pages", () => {
  expect(
    parseResourceArguments("page", "publish", [
      "source",
      "--project",
      "project",
      "--title",
      "Title",
      "--json",
    ]),
  ).toMatchObject({
    help: false,
    positionals: [resolve("source")],
    values: { project: resolve("project"), title: "Title", json: true },
  });
  expect(() => validateResourcePublish("page", undefined)).toThrow(
    "page publish requires --project",
  );
  expect(validateResourcePublish("page", ".")).toBeUndefined();
  expect(validateResourcePublish("diff", undefined)).toBeUndefined();
});
it("rejects unknown top-level commands", async () => {
  const result = await exec(process.execPath, [
    "--import",
    "tsx",
    "src/server/cli/main.ts",
    "unknown",
    "--json",
  ]).catch((error) => error);
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "invalid_arguments",
    message: expect.stringContaining("Unknown command: unknown"),
  });
});

it("normalizes resource publication paths", () => {
  const input = "~/project with spaces";
  const expected = join(homedir(), "project with spaces");
  expect(parseResourceArguments("page", "publish", [input, "--project", input])).toMatchObject({
    positionals: [expected],
    values: { project: expected },
  });
  expect(parseResourceArguments("diff", "publish", [input])).toMatchObject({
    positionals: [expected],
  });
});

it("rejects empty source and project publication paths", () => {
  for (const [resource, args] of [
    ["page", ["", "--project", "/project"]],
    ["page", ["/source", "--project", "   "]],
    ["diff", ["   "]],
  ] as const) {
    expect(
      () => parseResourceArguments(resource, "publish", [...args]),
      JSON.stringify([resource, args]),
    ).toThrow(expect.objectContaining({ code: "invalid_arguments" }));
  }
});

it("preserves delete IDs without path normalization", () => {
  expect(parseResourceArguments("page", "delete", ["artifact-id"]).positionals).toEqual([
    "artifact-id",
  ]);
});
