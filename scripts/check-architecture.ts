import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "@babel/parser";

const serverDirectory = resolve("src/server");
const clientDirectory = resolve("src/client");
const sharedDirectory = resolve("src/shared");
const agyDirectory = resolve(serverDirectory, "adapters/agy");
const claudeDirectory = resolve(serverDirectory, "adapters/claude");
const codexDirectory = resolve(serverDirectory, "adapters/codex");
const apiDirectory = resolve(serverDirectory, "api");
const apiContract = resolve("src/shared/api-contract.js");
const tmuxImplementations = ["tmux-service", "tmux-launcher"].map((name) =>
  resolve(serverDirectory, `interaction/${name}.js`),
);

export async function checkArchitecture() {
  const files = (await typescriptFiles(serverDirectory)).filter((file) => {
    const serverRelativePath = relative(serverDirectory, file);
    return (
      !serverRelativePath.startsWith(`adapters${sep}`) && serverRelativePath !== "create-hub.ts"
    );
  });
  await assertIndependent(files, [codexDirectory, claudeDirectory, agyDirectory]);
  await assertIndependent(
    [
      resolve(codexDirectory, "codex-session-source.ts"),
      resolve(claudeDirectory, "claude-session-source.ts"),
      resolve(agyDirectory, "agy-session-source.ts"),
      ...(await typescriptFiles(resolve(serverDirectory, "repository"))),
    ],
    [resolve(serverDirectory, "interaction/pane-binding-manager.js")],
  );
  await assertIndependent(await typescriptFiles(claudeDirectory), [codexDirectory, agyDirectory]);
  await assertIndependent(await typescriptFiles(codexDirectory), [claudeDirectory, agyDirectory]);
  await assertIndependent(await typescriptFiles(agyDirectory), [codexDirectory, claudeDirectory]);
  await assertIndependent(await typescriptFiles(resolve(serverDirectory, "repository")), [
    apiContract,
    apiDirectory,
  ]);
  await assertIndependent(await typescriptFiles(resolve(serverDirectory, "domain")), [apiContract]);
  await assertIndependent(
    await typescriptFiles(resolve(serverDirectory, "http")),
    tmuxImplementations,
  );
  const nonHttpServerFiles = (await typescriptFiles(serverDirectory)).filter(
    (file) => !relative(serverDirectory, file).startsWith(`http${sep}`),
  );
  await assertIndependent(nonHttpServerFiles, [
    resolve(serverDirectory, "http/router.js"),
    resolve(serverDirectory, "http/api-route-handler.js"),
  ]);
  await assertIndependent(await typescriptFiles(sharedDirectory), [
    serverDirectory,
    clientDirectory,
  ]);
  await assertNoCycles(serverDirectory, "src/server");
  await assertNoCycles(clientDirectory, "src/client");
  await assertAdrFrontmatter();
  await assertUsedCssTokens();
}

async function assertIndependent(files: string[], forbidden: string[]) {
  for (const file of files) {
    assert.deepEqual(
      forbiddenDependencies(file, await readFile(file, "utf8"), forbidden),
      [],
      file,
    );
  }
}

export function forbiddenDependencies(file: string, source: string, forbidden: string[]): string[] {
  return relativeDependencies(file, source).filter((dependency) =>
    forbidden.some(
      (path) => modulePath(dependency) === modulePath(path) || dependency.startsWith(path + sep),
    ),
  );
}

function relativeDependencies(file: string, source: string): string[] {
  const dependencies: string[] = [];
  function visit(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const node = value as Record<string, unknown>;
    let target: unknown;
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "ImportExpression":
        target = node.source;
        break;
      case "TSImportType":
        target = node.argument;
        break;
      case "TSExternalModuleReference":
        target = node.expression;
        break;
    }
    if (
      target !== null &&
      typeof target === "object" &&
      "value" in target &&
      typeof target.value === "string" &&
      target.value.startsWith(".")
    ) {
      dependencies.push(resolve(dirname(file), target.value));
    }
    Object.values(node).forEach(visit);
  }
  visit(
    parse(source, {
      sourceType: "module",
      plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
      createImportExpressions: true,
    }).program,
  );
  return dependencies;
}

export async function assertNoCycles(directory: string, label: string): Promise<void> {
  const files = await typescriptFiles(directory);
  const byModule = new Map(files.map((file) => [modulePath(file), file]));
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const key = modulePath(file);
    const deps = relativeDependencies(file, await readFile(file, "utf8"))
      .map((path) => {
        const dep = modulePath(path);
        return byModule.has(dep) || dep !== path ? dep : join(dep, "index");
      })
      .filter((dep) => byModule.has(dep));
    graph.set(key, [...new Set(deps)]);
  }
  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];
  function visit(node: string): void {
    const current = state.get(node);
    if (current === "visited") return;
    if (current === "visiting") {
      const cycle = [...stack.slice(stack.indexOf(node)), node].map((item) =>
        relative(directory, byModule.get(item) ?? item),
      );
      assert.fail(`Circular dependency in ${label}: ${cycle.join(" -> ")}`);
    }
    state.set(node, "visiting");
    stack.push(node);
    for (const dep of graph.get(node) ?? []) visit(dep);
    stack.pop();
    state.set(node, "visited");
  }
  for (const key of graph.keys()) visit(key);
}

async function assertAdrFrontmatter(): Promise<void> {
  const adrDirectory = resolve("docs/adr");
  const entries = await readdir(adrDirectory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-.*\.md$/.test(entry.name)) continue;
    const file = join(adrDirectory, entry.name);
    const content = await readFile(file, "utf8");
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
    assert.ok(match, `Missing YAML frontmatter in ${entry.name}`);
    assert.match(match[1], /^date:\s*\d{4}-\d{2}-\d{2}\s*$/m, `Missing date in ${entry.name}`);
  }
}

async function assertUsedCssTokens(): Promise<void> {
  const tokensFile = resolve("src/client/styles/tokens.css");
  const tokensSource = await readFile(tokensFile, "utf8");
  const unused = new Set<string>();
  for (const match of tokensSource.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)) {
    unused.add(match[1]);
  }
  const sourceFiles = [
    resolve("index.html"),
    ...(await matchingFiles(resolve("src"), (name) => /\.(?:css|ts|tsx)$/.test(name))),
  ];
  for (const file of sourceFiles) {
    const content = await readFile(file, "utf8");
    for (const match of content.matchAll(/var\(\s*(--[a-z0-9-]+)\s*[,)]/g)) {
      unused.delete(match[1]);
    }
  }
  assert.deepEqual(
    [...unused].sort(),
    [],
    `Unused CSS custom properties in ${relative(process.cwd(), tokensFile)}`,
  );
}

function modulePath(path: string): string {
  return path.replace(/\.(?:[cm]?[jt]sx?)$/, "");
}

async function typescriptFiles(directory: string): Promise<string[]> {
  return matchingFiles(directory, (name) => name.endsWith(".ts") || name.endsWith(".tsx"));
}

async function matchingFiles(
  directory: string,
  predicate: (name: string) => boolean,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return matchingFiles(path, predicate);
      return entry.isFile() && predicate(entry.name) ? [path] : [];
    }),
  );
  return files.flat();
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  await checkArchitecture();
}
