import { join } from "node:path";
import { parseArgs } from "node:util";

import { resolveHomeDirectory, resolvePathOption } from "../config.js";
import { DiffStore } from "../hosting/diff-store.js";
import { FileStore } from "../hosting/file-store.js";
import { HostingStore } from "../hosting/store.js";
import { CommandError } from "./command-error.js";
import { formatTable, output } from "./output.js";

const PUBLISH_USAGE: Record<string, string> = {
  page: "page publish <directory> --project <directory> [--name <name>]",
  file: "file publish <file> [--filename <name>]",
};

function resourceHelp(resource: string): string {
  const publishUsage = PUBLISH_USAGE[resource] ?? `${resource} publish <file>`;
  return `Usage: ahub-cli ${resource} <command> [options]
  ${publishUsage} [--title <title>]
  ${resource} list
  ${resource} delete <id>
Options: --home-dir <directory> --json --help
Commands operate on local Hub storage (default: ~/.agent-hub).`;
}

export async function runResourceCommand(
  resource: string,
  action: string | undefined,
  args: string[],
): Promise<void> {
  const { values, positionals, help } = parseResourceArguments(resource, action, args);
  if (help) {
    console.log(resourceHelp(resource));
    return;
  }
  const directory = join(resolveHomeDirectory(values["home-dir"]), "hosting");
  const pages = new HostingStore(directory);
  const diffs = new DiffStore(directory);
  const files = new FileStore(directory);
  if (action === "publish") {
    validateResourcePublish(resource, values.project);
    let entry: { title: string; url: string };
    if (resource === "page") {
      entry = await pages.publish(positionals[0], values.project!, values.name, values.title);
    } else if (resource === "file") {
      entry = await files.publish(positionals[0], {
        filename: values.filename,
        title: values.title,
      });
    } else {
      entry = await diffs.publish(positionals[0], values.title);
    }
    const title = entry.title.replace(/[\\[\]]/g, "\\$&").replace(/[\r\n]/g, " ");
    console.log(values.json ? JSON.stringify(entry) : `${entry.url}\n[${title}](${entry.url})`);
    return;
  }
  if (action === "list") {
    let entries: ResourceListEntry[];
    if (resource === "page") {
      entries = (await pages.entries()).map(({ artifact }) => artifact);
    } else if (resource === "file") {
      entries = await files.list();
    } else {
      entries = await diffs.list();
    }
    output(entries, values.json ?? false, formatResourceList(resource, entries));
    return;
  }
  if (resource === "page") await pages.delete(positionals[0]);
  else if (resource === "file") await files.delete(positionals[0]);
  else await diffs.delete(positionals[0]);
  output(
    { id: positionals[0], deleted: true },
    values.json ?? false,
    `Deleted ${resource} ${positionals[0]}`,
  );
}

interface ResourceListEntry {
  id: string;
  project?: string;
  filename?: string;
  size?: number;
  title: string;
  url: string;
}

function listColumns(resource: string): {
  headers: string[];
  row: (entry: ResourceListEntry) => string[];
  empty: string;
} {
  if (resource === "page") {
    return {
      headers: ["ID", "PROJECT", "TITLE", "URL"],
      row: (entry) => [entry.id, entry.project ?? "", entry.title, entry.url],
      empty: "pages",
    };
  }
  if (resource === "file") {
    return {
      headers: ["ID", "FILENAME", "SIZE", "TITLE", "URL"],
      row: (entry) => [
        entry.id,
        entry.filename ?? "",
        String(entry.size ?? 0),
        entry.title,
        entry.url,
      ],
      empty: "files",
    };
  }
  return {
    headers: ["ID", "TITLE", "URL"],
    row: (entry) => [entry.id, entry.title, entry.url],
    empty: "diffs",
  };
}

function formatResourceList(resource: string, entries: ResourceListEntry[]): string {
  const { headers, row, empty } = listColumns(resource);
  const table = formatTable(headers, entries.map(row));
  return table + (entries.length ? "" : `\nNo ${empty}.`);
}

function parseResourceArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        project: { type: "string" },
        name: { type: "string" },
        filename: { type: "string" },
        title: { type: "string" },
        "home-dir": { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new CommandError(
      "invalid_arguments",
      error instanceof Error ? error.message : "Invalid arguments",
    );
  }
}

export function parseResourceArguments(
  resource: string,
  action: string | undefined,
  args: string[],
) {
  const { values, positionals } = parseResourceArgs(args);
  if (values.help || action === "--help" || action === undefined) {
    return { values, positionals, help: true as const };
  }
  if (
    !["publish", "list", "delete"].includes(action) ||
    positionals.length !== (action === "list" ? 0 : 1)
  )
    throw new CommandError(
      "invalid_arguments",
      "Expected page/file/diff publish <source>, list, or delete <id>",
    );
  const allowed = new Set(["home-dir", "json", "help"]);
  if (action === "publish") {
    allowed.add("title");
    if (resource === "page") {
      allowed.add("project");
      allowed.add("name");
    } else if (resource === "file") {
      allowed.add("filename");
    }
  }
  for (const option of Object.keys(values)) {
    if (!allowed.has(option))
      throw new CommandError(
        "invalid_arguments",
        `Option --${option} is not supported for ${resource} ${action}`,
      );
  }
  if (action === "publish") {
    try {
      positionals[0] = resolvePathOption("source", positionals[0]);
      if (values.project !== undefined) {
        values.project = resolvePathOption("project", values.project);
      }
    } catch (error) {
      throw new CommandError(
        "invalid_arguments",
        error instanceof Error ? error.message : "Invalid path",
      );
    }
  }
  return { values, positionals, help: false as const };
}

export function validateResourcePublish(resource: string, project: string | undefined): void {
  if (resource === "page" && !project)
    throw new CommandError("invalid_arguments", "page publish requires --project");
}
