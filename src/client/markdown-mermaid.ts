import type { Preferences } from "./state/preferences";

export type MermaidTheme = Preferences["theme"];

interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
}

const MERMAID_BASE_THEME_VARIABLES: Record<string, string> = {
  fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
  fontSize: "14px",
};

const MERMAID_THEME_VARIABLES: Record<MermaidTheme, Record<string, string>> = {
  cold: {
    background: "#ffffff",
    primaryColor: "#eef5f6",
    primaryTextColor: "#1f2328",
    primaryBorderColor: "#176b75",
    lineColor: "#59636e",
    secondaryColor: "#f6f8fa",
    secondaryTextColor: "#1f2328",
    secondaryBorderColor: "#c8d1da",
    tertiaryColor: "#f3f4f6",
    tertiaryTextColor: "#1f2328",
    tertiaryBorderColor: "#d1d9e0",
    clusterBkg: "#f6f8fa",
    clusterBorder: "#c8d1da",
    edgeLabelBackground: "#ffffff",
  },
  warm: {
    background: "#fffefb",
    primaryColor: "#eaf1ec",
    primaryTextColor: "#263d36",
    primaryBorderColor: "#3e7563",
    lineColor: "#5f6b5f",
    secondaryColor: "#f5f6ee",
    secondaryTextColor: "#263d36",
    secondaryBorderColor: "#c7cec0",
    tertiaryColor: "#eef1e9",
    tertiaryTextColor: "#263d36",
    tertiaryBorderColor: "#dddeda",
    clusterBkg: "#f5f6ee",
    clusterBorder: "#c7cec0",
    edgeLabelBackground: "#fffefb",
  },
};

const defaultMermaidLoader = () => import("mermaid").then((module) => module.default as MermaidApi);

let mermaidLoader: () => Promise<MermaidApi> = defaultMermaidLoader;
let mermaidModulePromise: Promise<MermaidApi> | null = null;
let initializedTheme: MermaidTheme | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();
let nextDiagramId = 0;

/**
 * Ensure rendered SVG has explicit pixel width/height matching its viewBox so
 * rendering inside an <img> tag preserves natural dimensions without collapsing.
 */
export function normalizeMermaidSvg(svg: string): string {
  return svg.replace(/<svg\b([^>]*)>/i, (fullTag, rawAttrs: string) => {
    const viewBoxMatch = /\bviewBox=["']([^"']+)["']/i.exec(rawAttrs);
    if (!viewBoxMatch) return fullTag;
    const parts = viewBoxMatch[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length !== 4 || !Number.isFinite(parts[2]) || !Number.isFinite(parts[3])) {
      return fullTag;
    }
    const width = Math.ceil(parts[2]);
    const height = Math.ceil(parts[3]);
    if (width <= 0 || height <= 0) return fullTag;

    let attrs = rawAttrs.replace(/\s+\b(?:width|height)=["'][^"']*["']/gi, "");
    if (!/\bxmlns=/i.test(attrs)) {
      attrs += ' xmlns="http://www.w3.org/2000/svg"';
    }
    return `<svg${attrs} width="${width}" height="${height}">`;
  });
}

async function runMermaidRender(
  code: string,
  theme: MermaidTheme,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  mermaidModulePromise ??= mermaidLoader().catch((error) => {
    mermaidModulePromise = null;
    throw error;
  });
  const mermaid = await mermaidModulePromise;
  signal?.throwIfAborted();
  if (initializedTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "base",
      themeVariables: {
        ...MERMAID_BASE_THEME_VARIABLES,
        ...MERMAID_THEME_VARIABLES[theme],
      },
      flowchart: {
        useMaxWidth: false,
      },
      sequence: {
        useMaxWidth: false,
      },
    });
    initializedTheme = theme;
  }

  const id = `ahub-mermaid-${++nextDiagramId}`;
  try {
    const { svg } = await mermaid.render(id, code);
    return normalizeMermaidSvg(svg);
  } finally {
    if (typeof document !== "undefined") {
      document.getElementById(`d${id}`)?.remove();
    }
  }
}

export function renderMermaidDiagram(
  code: string,
  theme: MermaidTheme,
  signal?: AbortSignal,
): Promise<string> {
  const task = renderQueue.then(() => runMermaidRender(code, theme, signal));
  renderQueue = task.catch(() => undefined);
  return task;
}

export function resetMermaidRendererForTests(loader?: () => Promise<MermaidApi>): void {
  mermaidLoader = loader ?? defaultMermaidLoader;
  mermaidModulePromise = null;
  initializedTheme = null;
  renderQueue = Promise.resolve();
  nextDiagramId = 0;
}
