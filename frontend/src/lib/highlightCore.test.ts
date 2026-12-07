import { describe, it, expect } from "vitest";
import type { ThemedToken } from "shiki/core";
import type { DiffHunk, DiffSegment } from "../../bindings/gitnap/internal/git/models";
import {
  MAX_HIGHLIGHT_LINES,
  MAX_HIGHLIGHT_LINE_LENGTH,
  detectLanguage,
  exceedsHighlightBudget,
  highlightSingleHunk,
  mergeTokensAndSegments,
  toPlainHighlighted,
} from "./highlightCore";

function makeHunk(lines: Array<{ content: string; segments?: DiffSegment[] }>): DiffHunk {
  return {
    header: "@@ -1,1 +1,1 @@",
    oldStart: 1,
    oldCount: 1,
    newStart: 1,
    newCount: 1,
    lines: lines.map((l, idx) => ({
      type: "context",
      oldLine: idx + 1,
      newLine: idx + 1,
      content: l.content,
      segments: l.segments ?? null,
    })),
  };
}

describe("detectLanguage", () => {
  it("recognizes special filenames case-insensitively", () => {
    expect(detectLanguage("Dockerfile")).toBe("dockerfile");
    expect(detectLanguage("deploy/Dockerfile.prod")).toBe("dockerfile");
    expect(detectLanguage("Makefile")).toBe("makefile");
    expect(detectLanguage("sub/GNUmakefile")).toBe("makefile");
    expect(detectLanguage("go.mod")).toBeNull();
    expect(detectLanguage("go.sum")).toBeNull();
  });

  it("maps known extensions and returns null for unknown or extensionless paths", () => {
    expect(detectLanguage("frontend/src/App.tsx")).toBe("tsx");
    expect(detectLanguage("internal/git/repo.go")).toBe("go");
    expect(detectLanguage("scripts/release.sh")).toBe("bash");
    expect(detectLanguage("README.MD")).toBe("markdown");
    expect(detectLanguage("README")).toBeNull();
    expect(detectLanguage("archive.")).toBeNull();
    expect(detectLanguage("data.unknownext")).toBeNull();
  });
});

describe("mergeTokensAndSegments", () => {
  it("falls back to plain spans when tokens are missing or mismatched in length", () => {
    const segments: DiffSegment[] = [
      { text: "foo", changed: false },
      { text: "Bar", changed: true },
    ];

    expect(mergeTokensAndSegments("fooBar", undefined, segments)).toEqual([
      { text: "foo", changed: false },
      { text: "Bar", changed: true },
    ]);

    const badTokens = [{ content: "foo", offset: 0, color: "#111" }] as ThemedToken[];
    expect(mergeTokensAndSegments("fooBar", badTokens, segments)).toEqual([
      { text: "foo", changed: false },
      { text: "Bar", changed: true },
    ]);
  });

  it("intersects syntax tokens with inline word-diff segments along the line", () => {
    const tokens = [
      { content: "const ", offset: 0, color: "#00f", fontStyle: 1 },
      { content: "value", offset: 6, color: "#222" },
    ] as ThemedToken[];
    const segments: DiffSegment[] = [
      { text: "const val", changed: false },
      { text: "ue", changed: true },
    ];

    expect(mergeTokensAndSegments("const value", tokens, segments)).toEqual([
      { text: "const ", color: "#00f", fontStyle: 1, changed: false },
      { text: "val", color: "#222", fontStyle: undefined, changed: false },
      { text: "ue", color: "#222", fontStyle: undefined, changed: true },
    ]);
  });

  it("ignores mismatched segments and preserves syntax tokens", () => {
    const tokens = [{ content: "abc", offset: 0, color: "#111" }] as ThemedToken[];
    const badSegments: DiffSegment[] = [{ text: "ab", changed: true }];

    expect(mergeTokensAndSegments("abc", tokens, badSegments)).toEqual([
      { text: "abc", color: "#111", fontStyle: undefined, changed: false },
    ]);
  });
});

describe("exceedsHighlightBudget", () => {
  it("returns false within line count and line length budgets", () => {
    const hunk = makeHunk([
      { content: "a".repeat(MAX_HIGHLIGHT_LINE_LENGTH) },
    ]);
    expect(exceedsHighlightBudget([hunk])).toBe(false);
  });

  it("returns true when total lines exceed MAX_HIGHLIGHT_LINES", () => {
    const lines = Array.from({ length: MAX_HIGHLIGHT_LINES + 1 }, () => ({
      content: "x",
    }));
    expect(exceedsHighlightBudget([makeHunk(lines)])).toBe(true);
  });

  it("returns true when any single line exceeds MAX_HIGHLIGHT_LINE_LENGTH", () => {
    const hunk = makeHunk([
      { content: "a".repeat(MAX_HIGHLIGHT_LINE_LENGTH + 1) },
    ]);
    expect(exceedsHighlightBudget([hunk])).toBe(true);
  });
});

describe("toPlainHighlighted & highlightSingleHunk fallback", () => {
  it("preserves inline segments when falling back to plain highlighting", () => {
    const hunk = makeHunk([
      {
        content: "hello world",
        segments: [
          { text: "hello ", changed: false },
          { text: "world", changed: true },
        ],
      },
    ]);

    const expected = {
      lines: [
        [
          { text: "hello ", changed: false },
          { text: "world", changed: true },
        ],
      ],
    };

    expect(toPlainHighlighted([hunk])).toEqual([expected]);
    expect(highlightSingleHunk(hunk, null, "typescript")).toEqual(expected);
  });
});
