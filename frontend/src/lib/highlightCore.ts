import {
  createHighlighterCore,
  type HighlighterCore,
  type LanguageRegistration,
  type ThemedToken,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import githubLight from "shiki/themes/github-light.mjs";
import type { DiffHunk, DiffSegment } from "../../bindings/gitnap/internal/git/models";

/** Skip Shiki above this many total diff lines; plain + word-diff only. */
export const MAX_HIGHLIGHT_LINES = 2500;
/** Skip Shiki when any single line exceeds this; plain + word-diff only. */
export const MAX_HIGHLIGHT_LINE_LENGTH = 2000;

type LangModule = { default: LanguageRegistration[] };

const LANG_LOADERS: Record<string, () => Promise<LangModule>> = {
  bash: () => import("shiki/langs/bash.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  less: () => import("shiki/langs/less.mjs"),
  makefile: () => import("shiki/langs/makefile.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  mdx: () => import("shiki/langs/mdx.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

const EXT_TO_LANG: Record<string, string> = {
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  css: "css",
  diff: "diff",
  patch: "diff",
  go: "go",
  gql: "graphql",
  graphql: "graphql",
  htm: "html",
  html: "html",
  ini: "ini",
  conf: "ini",
  java: "java",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "jsonc",
  jsx: "jsx",
  kt: "kotlin",
  kts: "kotlin",
  less: "less",
  mk: "makefile",
  md: "markdown",
  markdown: "markdown",
  mdx: "mdx",
  php: "php",
  py: "python",
  rb: "ruby",
  rs: "rust",
  scss: "scss",
  sql: "sql",
  svelte: "svelte",
  swift: "swift",
  toml: "toml",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  vue: "vue",
  xml: "xml",
  svg: "xml",
  plist: "xml",
  yml: "yaml",
  yaml: "yaml",
};

export function detectLanguage(filePath: string): string | null {
  const base = filePath.split("/").pop()?.toLowerCase() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (base === "makefile" || base === "gnumakefile") {
    return "makefile";
  }
  if (base === "go.mod" || base === "go.sum") {
    return null;
  }
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) {
    return null;
  }
  const ext = base.slice(dot + 1);
  return EXT_TO_LANG[ext] ?? null;
}

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();
const pendingLangs = new Map<string, Promise<boolean>>();

async function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [githubLight],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
  }
  return highlighterPromise;
}

export async function ensureLanguage(lang: string): Promise<HighlighterCore | null> {
  const loader = LANG_LOADERS[lang];
  if (!loader) {
    return null;
  }

  const hl = await getHighlighter();
  if (loadedLangs.has(lang)) {
    return hl;
  }

  let pending = pendingLangs.get(lang);
  if (!pending) {
    pending = loader()
      .then(async (mod) => {
        await hl.loadLanguage(mod.default);
        loadedLangs.add(lang);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        pendingLangs.delete(lang);
      });
    pendingLangs.set(lang, pending);
  }

  const ok = await pending;
  return ok ? hl : null;
}

export interface RenderedSpan {
  text: string;
  color?: string;
  fontStyle?: number;
  changed: boolean;
}

export interface HighlightedHunk {
  // Indexed parallel to hunk.lines[i]
  lines: RenderedSpan[][];
}

function buildPlainSpans(content: string, segments?: DiffSegment[] | null): RenderedSpan[] {
  if (segments && segments.length > 0) {
    return segments.map((s) => ({ text: s.text, changed: s.changed }));
  }
  return [{ text: content, changed: false }];
}

/**
 * Intersects Shiki syntax tokens with Go's inline word-diff segments along the exact
 * same line string so both syntax colors and changed-word highlights render together.
 */
export function mergeTokensAndSegments(
  content: string,
  tokens: ThemedToken[] | undefined,
  segments?: DiffSegment[] | null
): RenderedSpan[] {
  if (!tokens || tokens.length === 0) {
    return buildPlainSpans(content, segments);
  }

  const tokenTextLen = tokens.reduce((acc, t) => acc + t.content.length, 0);
  if (tokenTextLen !== content.length) {
    return buildPlainSpans(content, segments);
  }

  if (!segments || segments.length === 0) {
    return tokens.map((t) => ({
      text: t.content,
      color: t.color,
      fontStyle: t.fontStyle,
      changed: false,
    }));
  }

  const segTextLen = segments.reduce((acc, s) => acc + s.text.length, 0);
  if (segTextLen !== content.length) {
    return tokens.map((t) => ({
      text: t.content,
      color: t.color,
      fontStyle: t.fontStyle,
      changed: false,
    }));
  }

  const out: RenderedSpan[] = [];
  let ti = 0;
  let toff = 0;
  let si = 0;
  let soff = 0;

  while (ti < tokens.length && si < segments.length) {
    const tok = tokens[ti];
    const seg = segments[si];
    const trem = tok.content.length - toff;
    const srem = seg.text.length - soff;
    const take = Math.min(trem, srem);

    if (take > 0) {
      out.push({
        text: tok.content.slice(toff, toff + take),
        color: tok.color,
        fontStyle: tok.fontStyle,
        changed: seg.changed,
      });
    }

    toff += take;
    soff += take;
    if (toff >= tok.content.length) {
      ti++;
      toff = 0;
    }
    if (soff >= seg.text.length) {
      si++;
      soff = 0;
    }
  }

  return out;
}

/** Shiki is skipped above these bounds; plain + inline word-diff only. */
export function exceedsHighlightBudget(hunks: DiffHunk[]): boolean {
  let total = 0;
  for (const hunk of hunks) {
    const lines = hunk.lines ?? [];
    total += lines.length;
    if (total > MAX_HIGHLIGHT_LINES) {
      return true;
    }
    for (const line of lines) {
      if (line.content.length > MAX_HIGHLIGHT_LINE_LENGTH) {
        return true;
      }
    }
  }
  return false;
}

export function toPlainHighlighted(hunks: DiffHunk[]): HighlightedHunk[] {
  return hunks.map((hunk) => ({
    lines: (hunk.lines ?? []).map((line) =>
      buildPlainSpans(line.content, line.segments)
    ),
  }));
}

/**
 * Tokenize a single hunk with Shiki (JS regex engine, no WASM). Old-side context
 * (del + context) and new-side context (add + context) are each highlighted
 * as contiguous snippets so multi-line comments and strings keep proper state.
 */
export function highlightSingleHunk(
  hunk: DiffHunk,
  hl: HighlighterCore | null,
  lang: string | null
): HighlightedHunk {
  const lines = hunk.lines ?? [];
  if (!hl || !lang || lines.length === 0) {
    return {
      lines: lines.map((line) => buildPlainSpans(line.content, line.segments)),
    };
  }

  // Highlight old-side context (del + context) and new-side context (add + context)
  // as contiguous snippets so multi-line comments and strings keep proper state.
  const oldIndices: number[] = [];
  const oldLines: string[] = [];
  const newIndices: number[] = [];
  const newLines: string[] = [];

  lines.forEach((line, idx) => {
    if (line.type === "del" || line.type === "context") {
      oldIndices.push(idx);
      oldLines.push(line.content);
    }
    if (line.type === "add" || line.type === "context") {
      newIndices.push(idx);
      newLines.push(line.content);
    }
  });

  const lineTokens: (ThemedToken[] | undefined)[] = new Array(lines.length);

  if (oldLines.length > 0) {
    const oldResult = hl.codeToTokens(oldLines.join("\n"), {
      lang,
      theme: "github-light",
    });
    oldIndices.forEach((lineIdx, pos) => {
      lineTokens[lineIdx] = oldResult.tokens[pos];
    });
  }

  if (newLines.length > 0) {
    const newResult = hl.codeToTokens(newLines.join("\n"), {
      lang,
      theme: "github-light",
    });
    newIndices.forEach((lineIdx, pos) => {
      // Prefer new-side tokens for context lines; identical in almost all cases.
      lineTokens[lineIdx] = newResult.tokens[pos];
    });
  }

  return {
    lines: lines.map((line, idx) =>
      mergeTokensAndSegments(line.content, lineTokens[idx], line.segments)
    ),
  };
}

/**
 * Tokenize every hunk with Shiki (JS regex engine, no WASM).
 * Runs in a Web Worker via highlightDiffHunks; call directly only as fallback.
 */
export async function highlightDiffHunksMainThread(
  hunks: DiffHunk[],
  filePath: string
): Promise<HighlightedHunk[]> {
  if (exceedsHighlightBudget(hunks)) {
    return toPlainHighlighted(hunks);
  }

  const lang = detectLanguage(filePath);
  const hl = lang ? await ensureLanguage(lang) : null;

  return hunks.map((hunk) => highlightSingleHunk(hunk, hl, lang));
}
