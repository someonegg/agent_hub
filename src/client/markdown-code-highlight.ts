export const MAX_HIGHLIGHT_CHARS = 50_000;
export const MAX_HIGHLIGHT_LINES = 1000;

const LANGUAGE_ALIASES: Record<string, string> = {
  bash: "bash",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  csharp: "csharp",
  cs: "csharp",
  "c#": "csharp",
  css: "css",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  go: "go",
  golang: "go",
  graphql: "graphql",
  gql: "graphql",
  ini: "ini",
  toml: "ini",
  java: "java",
  javascript: "javascript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  kotlin: "kotlin",
  kt: "kotlin",
  makefile: "makefile",
  make: "makefile",
  mk: "makefile",
  markdown: "markdown",
  md: "markdown",
  php: "php",
  python: "python",
  py: "python",
  ruby: "ruby",
  rb: "ruby",
  rust: "rust",
  rs: "rust",
  scss: "scss",
  sql: "sql",
  swift: "swift",
  typescript: "typescript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  xml: "xml",
  html: "xml",
  htm: "xml",
  svg: "xml",
  xhtml: "xml",
  plist: "xml",
  yaml: "yaml",
  yml: "yaml",
};

type HighlighterFn = (code: string, language: string) => string;

const defaultLoader = () =>
  import("./markdown-code-highlight-runtime").then((module) => module.highlightWithHljs);

let loader: () => Promise<HighlighterFn> = defaultLoader;
let loadedHighlighter: HighlighterFn | null = null;
let loadingPromise: Promise<HighlighterFn> | null = null;

export function resolveHighlightLanguage(language?: string | null): string | null {
  if (!language) return null;
  const normalized = language.trim().toLowerCase().split(/\s+/)[0];
  if (!normalized || !Object.hasOwn(LANGUAGE_ALIASES, normalized)) return null;
  return LANGUAGE_ALIASES[normalized];
}

export function canHighlightCode(code: string, language?: string | null): string | null {
  if (!code || code.length > MAX_HIGHLIGHT_CHARS) return null;
  const resolved = resolveHighlightLanguage(language);
  if (!resolved) return null;
  let lines = 1;
  for (let index = 0; index < code.length; index += 1) {
    if (code.charCodeAt(index) === 10) {
      lines += 1;
      if (lines > MAX_HIGHLIGHT_LINES) return null;
    }
  }
  return resolved;
}

function runHighlight(code: string, language: string): string | null {
  if (!loadedHighlighter) return null;
  try {
    return loadedHighlighter(code, language);
  } catch {
    return null;
  }
}

export function highlightCodeSync(code: string, language?: string | null): string | null {
  if (!loadedHighlighter) return null;
  const resolved = canHighlightCode(code, language);
  if (!resolved) return null;
  return runHighlight(code, resolved);
}

export async function highlightCode(
  code: string,
  language?: string | null,
  signal?: AbortSignal,
): Promise<string | null> {
  const resolved = canHighlightCode(code, language);
  if (!resolved || signal?.aborted) return null;
  if (!loadedHighlighter) {
    loadingPromise ??= loader()
      .then((fn) => {
        loadedHighlighter = fn;
        return fn;
      })
      .catch((error) => {
        loadingPromise = null;
        throw error;
      });
    try {
      await loadingPromise;
    } catch {
      return null;
    }
  }
  if (signal?.aborted) return null;
  return runHighlight(code, resolved);
}

export function resetCodeHighlighterForTests(customLoader?: () => Promise<HighlighterFn>): void {
  loader = customLoader ?? defaultLoader;
  loadedHighlighter = null;
  loadingPromise = null;
}
