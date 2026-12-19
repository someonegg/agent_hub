import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@someonegg/agent-hub";

interface PackageInfo {
  readonly root: string;
  readonly version: string;
}

async function locatePackage(): Promise<PackageInfo | null> {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (true) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      if (manifest.name === PACKAGE_NAME && typeof manifest.version === "string") {
        return { root: directory, version: manifest.version };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

export async function packageRoot(): Promise<string> {
  const pkg = await locatePackage();
  if (!pkg) throw new Error("Cannot locate the Hub package");
  return pkg.root;
}

export async function packageVersion(): Promise<string> {
  const pkg = await locatePackage();
  if (!pkg) throw new Error("Cannot locate the Hub package version");
  return pkg.version;
}
