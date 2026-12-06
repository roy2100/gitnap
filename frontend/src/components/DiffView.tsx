import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileWarning,
  Image as ImageIcon,
  Search,
  Settings,
  X,
} from "lucide-react";
import type {
  DiffHunk,
  DiffLine,
  DiffResult,
} from "../../bindings/gitnap/internal/git/models";
import { ImageDiffView, type ImageDiffMode } from "./ImageDiffView";
import {
  buildSearchRegex,
  findLineMatches,
  splitSpansByMatches,
  type LineMatch,
  type SearchSpan,
} from "../lib/diffSearch";
import {
  getCachedHighlight,
  subscribeHighlightDiffHunks,
  type HighlightedHunk,
  type RenderedSpan,
} from "../lib/highlighter";
import { splitPath } from "./StatusBadge";

export type DiffViewMode = "unified" | "split";

// Flattened virtualizable rows. Matches are looked up at render time from
// searchResult so typing in the search box never rebuilds row identity.
type UnifiedVRow =
  | { kind: "hunk-header"; hunkIndex: number }
  | { kind: "line"; hunkIndex: number; lineIndex: number };

type SplitVRow =
  | { kind: "hunk-header"; hunkIndex: number }
  | { kind: "split"; hunkIndex: number; rowIndex: number };

interface DiffViewProps {
  diff: DiffResult | null;
  loading: boolean;
  error: string;
  viewMode: DiffViewMode;
  ignoreWhitespace: boolean;
  onChangeViewMode: (mode: DiffViewMode) => void;
  onToggleIgnoreWhitespace: () => void;
  onForceLoad: () => void;
  scrollResetKey?: string;
  emptyTitle?: string;
  emptyDescription?: string;
}

interface SplitRow {
  kind: "context" | "pair";
  left?: { line: DiffLine; spans: RenderedSpan[] };
  right?: { line: DiffLine; spans: RenderedSpan[] };
}

function buildSplitRows(hunk: DiffHunk, highlighted?: HighlightedHunk): SplitRow[] {
  const lines = hunk.lines ?? [];
  const rows: SplitRow[] = [];
  let i = 0;

  const getSpans = (idx: number, line: DiffLine): RenderedSpan[] => {
    const pre = highlighted?.lines[idx];
    if (pre) return pre;
    if (line.segments && line.segments.length > 0) {
      return line.segments.map((s) => ({ text: s.text, changed: s.changed }));
    }
    return [{ text: line.content, changed: false }];
  };

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "context") {
      const spans = getSpans(i, line);
      rows.push({
        kind: "context",
        left: { line, spans },
        right: { line, spans },
      });
      i++;
      continue;
    }

    const dels: { line: DiffLine; spans: RenderedSpan[] }[] = [];
    while (i < lines.length && lines[i].type === "del") {
      dels.push({ line: lines[i], spans: getSpans(i, lines[i]) });
      i++;
    }

    const adds: { line: DiffLine; spans: RenderedSpan[] }[] = [];
    while (i < lines.length && lines[i].type === "add") {
      adds.push({ line: lines[i], spans: getSpans(i, lines[i]) });
      i++;
    }

    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      rows.push({
        kind: "pair",
        left: dels[k],
        right: adds[k],
      });
    }
  }

  return rows;
}

function renderSpans(
  spans: RenderedSpan[],
  lineType: string,
  matches?: LineMatch[],
  activeMatchIndex?: number,
  attachAnchor = true
) {
  if (
    spans.length === 0 ||
    (spans.length === 1 && spans[0].text === "")
  ) {
    return "\u200b";
  }

  const finalSpans: SearchSpan[] = splitSpansByMatches(spans, matches);

  return finalSpans.map((span, idx) => {
    const style: React.CSSProperties = {};
    if (span.color) {
      style.color = span.color;
    }
    if (span.fontStyle) {
      if (span.fontStyle & 1) style.fontStyle = "italic";
      if (span.fontStyle & 2) style.fontWeight = 600;
    }
    const classes: string[] = [];
    if (span.changed) {
      classes.push(lineType === "add" ? "inline-changed-add" : "inline-changed-del");
    }
    if (span.matchIndex !== undefined) {
      classes.push("diff-search-match");
      if (span.matchIndex === activeMatchIndex) {
        classes.push("diff-search-match-active");
      }
    }

    return (
      <span
        key={idx}
        className={classes.length > 0 ? classes.join(" ") : undefined}
        style={style}
        data-diff-match={
          attachAnchor && span.isMatchStart && span.matchIndex !== undefined
            ? span.matchIndex
            : undefined
        }
      >
        {span.text}
      </span>
    );
  });
}

const HIGHLIGHT_HOLD_MS = 32;

interface RenderedDiff {
  diff: DiffResult | null;
  scrollKey: string;
  highlighted: (HighlightedHunk | undefined)[] | null;
}

function isHighlightableDiff(d: DiffResult | null): d is DiffResult {
  return Boolean(
    d && !d.isBinary && !d.isTooLarge && d.hunks && d.hunks.length > 0
  );
}

export function DiffView({
  diff,
  loading,
  error,
  viewMode,
  ignoreWhitespace,
  onChangeViewMode,
  onToggleIgnoreWhitespace,
  onForceLoad,
  scrollResetKey,
  emptyTitle = "No file selected",
  emptyDescription = "Select a changed file to inspect its diff.",
}: DiffViewProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const settingsRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const diffScrollRef = useRef<HTMLDivElement>(null);
  const effectiveScrollKey =
    scrollResetKey ?? `${diff?.oldPath ?? ""}:${diff?.path ?? ""}`;
  const [rendered, setRendered] = useState<RenderedDiff>(() => ({
    diff,
    scrollKey: effectiveScrollKey,
    highlighted: isHighlightableDiff(diff) ? getCachedHighlight(diff.hunks) : null,
  }));
  const renderedDiffRef = useRef<DiffResult | null>(rendered.diff);
  renderedDiffRef.current = rendered.diff;

  const propCachedHighlight = isHighlightableDiff(diff)
    ? getCachedHighlight(diff.hunks)
    : null;
  const canSwapImmediately =
    Boolean(error) ||
    !isHighlightableDiff(diff) ||
    propCachedHighlight !== null ||
    rendered.diff === null;

  let displayDiff: DiffResult | null;
  let displayScrollKey: string;
  let displayHighlighted: (HighlightedHunk | undefined)[] | null;

  if (rendered.diff === diff) {
    displayDiff = rendered.diff;
    displayScrollKey = effectiveScrollKey;
    displayHighlighted = rendered.highlighted ?? propCachedHighlight;
  } else if (canSwapImmediately) {
    displayDiff = diff;
    displayScrollKey = effectiveScrollKey;
    displayHighlighted = propCachedHighlight;
  } else {
    // Brief hold window while the worker highlights the new file's first viewport,
    // so both diff content and syntax colors swap atomically without a plain-text flash.
    displayDiff = rendered.diff;
    displayScrollKey = rendered.scrollKey;
    displayHighlighted = rendered.highlighted;
  }

  const lastScrollKeyRef = useRef(displayScrollKey);
  const prevDiffRef = useRef(displayDiff);
  const pendingScrollResetRef = useRef(false);

  const [imageDiffMode, setImageDiffMode] = useState<ImageDiffMode>("two-up");
  const [svgCodeMode, setSvgCodeMode] = useState(false);

  const hasImagePreview = Boolean(!error && displayDiff?.imageDiff);
  const isTextImage = Boolean(hasImagePreview && displayDiff && !displayDiff.isBinary);
  const showingImagePreview = Boolean(
    hasImagePreview && (displayDiff?.isBinary || !svgCodeMode)
  );
  const canCompareImageModes = Boolean(
    showingImagePreview &&
      displayDiff?.imageDiff &&
      !displayDiff.imageDiff.tooLarge &&
      displayDiff.imageDiff.old &&
      displayDiff.imageDiff.new
  );

  const hasSearchableDiff = Boolean(
    !error &&
      displayDiff &&
      !showingImagePreview &&
      !displayDiff.isBinary &&
      !displayDiff.isTooLarge &&
      displayDiff.hunks &&
      displayDiff.hunks.length > 0
  );

  useEffect(() => {
    if (!settingsOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [settingsOpen]);

  useEffect(() => {
    if (error || !isHighlightableDiff(diff)) {
      setRendered({ diff, scrollKey: effectiveScrollKey, highlighted: null });
      return;
    }

    const cached = getCachedHighlight(diff.hunks);
    if (cached) {
      setRendered({ diff, scrollKey: effectiveScrollKey, highlighted: cached });
      return;
    }

    const shouldHold =
      renderedDiffRef.current !== null && renderedDiffRef.current !== diff;

    if (!shouldHold) {
      setRendered({ diff, scrollKey: effectiveScrollKey, highlighted: null });
    }

    let firstBatchArrived = false;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const cancel = subscribeHighlightDiffHunks(
      diff.hunks!,
      diff.path,
      (hl) => {
        if (disposed) return;
        firstBatchArrived = true;
        if (holdTimer !== null) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
        setRendered({ diff, scrollKey: effectiveScrollKey, highlighted: hl });
      }
    );

    if (shouldHold && !firstBatchArrived) {
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (!disposed && !firstBatchArrived) {
          setRendered({ diff, scrollKey: effectiveScrollKey, highlighted: null });
        }
      }, HIGHLIGHT_HOLD_MS);
    }

    return () => {
      disposed = true;
      if (holdTimer !== null) {
        clearTimeout(holdTimer);
      }
      cancel();
    };
  }, [diff, effectiveScrollKey, error]);

  const splitHunks = useMemo(() => {
    if (viewMode !== "split" || !displayDiff?.hunks) return [];
    return displayDiff.hunks.map((hunk, idx) => ({
      hunk,
      rows: buildSplitRows(hunk, displayHighlighted?.[idx]),
    }));
  }, [viewMode, displayDiff, displayHighlighted]);

  const unifiedRows = useMemo<UnifiedVRow[]>(() => {
    if (viewMode !== "unified" || !displayDiff?.hunks) return [];
    const hunks = displayDiff.hunks;
    const rows: UnifiedVRow[] = [];
    hunks.forEach((_hunk, hunkIndex) => {
      rows.push({ kind: "hunk-header", hunkIndex });
      const lines = hunks[hunkIndex].lines ?? [];
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        rows.push({ kind: "line", hunkIndex, lineIndex });
      }
    });
    return rows;
  }, [viewMode, displayDiff]);

  const splitRows = useMemo<SplitVRow[]>(() => {
    if (viewMode !== "split") return [];
    const rows: SplitVRow[] = [];
    splitHunks.forEach(({ rows: hunkRows }, hunkIndex) => {
      rows.push({ kind: "hunk-header", hunkIndex });
      for (let rowIndex = 0; rowIndex < hunkRows.length; rowIndex++) {
        rows.push({ kind: "split", hunkIndex, rowIndex });
      }
    });
    return rows;
  }, [viewMode, splitHunks]);

  const activeRows: (UnifiedVRow | SplitVRow)[] =
    viewMode === "unified" ? unifiedRows : splitRows;

  const diffVirtualizer = useVirtualizer({
    count: activeRows.length,
    getScrollElement: () => diffScrollRef.current,
    // Per-file measurement keys: switching files must not reuse wrapped
    // heights measured for a different file at the same index.
    getItemKey: (index) => `${displayScrollKey}|${viewMode}|${index}`,
    estimateSize: (index) =>
      activeRows[index]?.kind === "hunk-header" ? 28 : 22,
    overscan: 25,
  });

  useEffect(() => {
    const el = diffScrollRef.current;
    if (!el) return;
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth !== lastWidth) {
        lastWidth = nextWidth;
        diffVirtualizer.measure();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [diffVirtualizer, viewMode, hasSearchableDiff]);

  const searchResult = useMemo(() => {
    if (!searchOpen || !hasSearchableDiff || !displayDiff?.hunks) {
      return {
        total: 0,
        unified: null as LineMatch[][][] | null,
        split: null as { left?: LineMatch[]; right?: LineMatch[] }[][] | null,
      };
    }

    const regex = buildSearchRegex(searchQuery);
    if (!regex) {
      return {
        total: 0,
        unified: null as LineMatch[][][] | null,
        split: null as { left?: LineMatch[]; right?: LineMatch[] }[][] | null,
      };
    }

    let total = 0;

    if (viewMode === "unified") {
      const unified = displayDiff.hunks.map((hunk) =>
        (hunk.lines ?? []).map((line) => {
          const m = findLineMatches(line.content, regex, total);
          total += m.length;
          return m;
        })
      );
      return { total, unified, split: null };
    }

    const split = splitHunks.map(({ rows }) =>
      rows.map((row) => {
        if (row.kind === "context") {
          const line = row.left?.line ?? row.right?.line;
          const m = line ? findLineMatches(line.content, regex, total) : [];
          total += m.length;
          return { left: m, right: m };
        }

        let left: LineMatch[] | undefined;
        if (row.left) {
          left = findLineMatches(row.left.line.content, regex, total);
          total += left.length;
        }
        let right: LineMatch[] | undefined;
        if (row.right) {
          right = findLineMatches(row.right.line.content, regex, total);
          total += right.length;
        }
        return { left, right };
      })
    );
    return { total, unified: null, split };
  }, [searchOpen, searchQuery, hasSearchableDiff, displayDiff, viewMode, splitHunks]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [displayDiff, viewMode, searchQuery]);

  const currentMatchIndex =
    searchResult.total > 0 && activeMatchIndex < searchResult.total
      ? activeMatchIndex
      : 0;

  useEffect(() => {
    if (searchOpen && hasSearchableDiff) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [searchOpen, hasSearchableDiff]);

  useLayoutEffect(() => {
    if (lastScrollKeyRef.current !== displayScrollKey) {
      lastScrollKeyRef.current = displayScrollKey;
      pendingScrollResetRef.current = true;
    }

    if (displayDiff !== prevDiffRef.current) {
      prevDiffRef.current = displayDiff;
      if (pendingScrollResetRef.current) {
        const container = diffScrollRef.current;
        if (container) {
          container.scrollTop = 0;
          container.scrollLeft = 0;
        }
        pendingScrollResetRef.current = false;
      }
    }
  }, [displayScrollKey, displayDiff]);

  // Maps each in-diff match index to its flattened virtual row so offscreen
  // matches scroll into view reliably even while virtualized (unmounted).
  const matchRowIndices = useMemo<number[]>(() => {
    if (!searchOpen || !hasSearchableDiff || searchResult.total === 0) {
      return [];
    }
    const out: number[] = [];
    if (viewMode === "unified" && searchResult.unified) {
      let rowIdx = 0;
      for (const hunkMatches of searchResult.unified) {
        rowIdx += 1; // hunk header has no matches
        for (const lineMatches of hunkMatches) {
          for (let k = 0; k < lineMatches.length; k++) {
            out.push(rowIdx);
          }
          rowIdx += 1;
        }
      }
    } else if (viewMode === "split" && searchResult.split) {
      let rowIdx = 0;
      for (const hunkRows of searchResult.split) {
        rowIdx += 1; // hunk header has no matches
        for (const rowMatches of hunkRows) {
          for (let k = 0; k < (rowMatches.left?.length ?? 0); k++) {
            out.push(rowIdx);
          }
          // Context rows share the same match array on both sides; pair rows
          // count right-side matches after left-side ones.
          if (rowMatches.right !== rowMatches.left) {
            for (let k = 0; k < (rowMatches.right?.length ?? 0); k++) {
              out.push(rowIdx);
            }
          }
          rowIdx += 1;
        }
      }
    }
    return out;
  }, [searchOpen, hasSearchableDiff, searchResult, viewMode]);

  useEffect(() => {
    if (
      !searchOpen ||
      !hasSearchableDiff ||
      !searchQuery ||
      searchResult.total === 0
    ) {
      return;
    }
    const rowIndex = matchRowIndices[currentMatchIndex];
    if (rowIndex === undefined) return;
    // Virtualizer estimates unmeasured rows, then corrects as they mount.
    diffVirtualizer.scrollToIndex(rowIndex, { align: "center" });
  }, [
    searchOpen,
    hasSearchableDiff,
    searchQuery,
    currentMatchIndex,
    diff,
    viewMode,
    searchResult.total,
    matchRowIndices,
    diffVirtualizer,
  ]);

  const goToNextMatch = useCallback(() => {
    if (searchResult.total === 0) return;
    setActiveMatchIndex((prev) => (prev + 1) % searchResult.total);
  }, [searchResult.total]);

  const goToPrevMatch = useCallback(() => {
    if (searchResult.total === 0) return;
    setActiveMatchIndex(
      (prev) => (prev - 1 + searchResult.total) % searchResult.total
    );
  }, [searchResult.total]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "f"
      ) {
        if (!hasSearchableDiff || document.querySelector(".modal-backdrop")) {
          return;
        }
        e.preventDefault();
        setSettingsOpen(false);
        setSearchOpen(true);
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (!searchOpen || !hasSearchableDiff) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        if (e.shiftKey) {
          goToPrevMatch();
        } else {
          goToNextMatch();
        }
        return;
      }

      if (
        e.key === "Escape" &&
        !settingsOpen &&
        !document.querySelector(".modal-backdrop") &&
        !document.querySelector(".repo-popover")
      ) {
        e.preventDefault();
        setSearchOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchOpen, hasSearchableDiff, settingsOpen, goToNextMatch, goToPrevMatch]);

  const pathDisplay = displayDiff
    ? displayDiff.oldPath && displayDiff.oldPath !== displayDiff.path
      ? `${displayDiff.oldPath} → ${displayDiff.path}`
      : displayDiff.path
    : "";

  const pathParts = displayDiff ? splitPath(displayDiff.path) : null;

  // Non-null snapshot for callbacks (TS drops property narrowing inside them).
  const diffHunks = displayDiff?.hunks ?? [];

  const virtualItems = diffVirtualizer.getVirtualItems();
  const paddingTop = virtualItems.length > 0 ? virtualItems[0].start : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? Math.max(
          0,
          diffVirtualizer.getTotalSize() -
            virtualItems[virtualItems.length - 1].end
        )
      : 0;

  return (
    <div className="diff-pane">
      <div className="diff-header">
        <div className="diff-filepath" title={pathDisplay}>
          {displayDiff && pathParts ? (
            <>
              {hasImagePreview ? (
                <ImageIcon size={14} className="diff-filepath-icon" aria-hidden="true" />
              ) : (
                <FileCode2 size={14} className="diff-filepath-icon" aria-hidden="true" />
              )}
              <span className="diff-filepath-text">
                {displayDiff.oldPath && displayDiff.oldPath !== displayDiff.path && (
                  <span className="file-dir">{displayDiff.oldPath} → </span>
                )}
                {pathParts.dir && <span className="file-dir">{pathParts.dir}</span>}
                <span className="file-basename">{pathParts.base}</span>
              </span>
            </>
          ) : (
            "Diff"
          )}
        </div>

        <div className="diff-header-actions" ref={settingsRef}>
          {displayDiff && !displayDiff.isBinary && !displayDiff.isTooLarge && (
            <span className="diff-stats">
              <span className="stat-pill stat-add">+{displayDiff.additions}</span>
              <span className="stat-pill stat-del">-{displayDiff.deletions}</span>
            </span>
          )}

          {canCompareImageModes && (
            <div className="diff-mode-segmented" role="group" aria-label="Image diff mode">
              <button
                type="button"
                className={`diff-mode-btn${imageDiffMode === "two-up" ? " active" : ""}`}
                onClick={() => setImageDiffMode("two-up")}
              >
                2-up
              </button>
              <button
                type="button"
                className={`diff-mode-btn${imageDiffMode === "swipe" ? " active" : ""}`}
                onClick={() => setImageDiffMode("swipe")}
              >
                Swipe
              </button>
              <button
                type="button"
                className={`diff-mode-btn${imageDiffMode === "onion" ? " active" : ""}`}
                onClick={() => setImageDiffMode("onion")}
              >
                Onion
              </button>
            </div>
          )}

          {(!showingImagePreview || isTextImage) && (
            <div className="diff-mode-segmented" role="group" aria-label="Diff view mode">
              {isTextImage && (
                <button
                  type="button"
                  className={`diff-mode-btn${!svgCodeMode ? " active" : ""}`}
                  onClick={() => setSvgCodeMode(false)}
                >
                  Preview
                </button>
              )}
              <button
                type="button"
                className={`diff-mode-btn${(!isTextImage || svgCodeMode) && viewMode === "unified" ? " active" : ""}`}
                onClick={() => {
                  if (isTextImage) setSvgCodeMode(true);
                  onChangeViewMode("unified");
                }}
              >
                Unified
              </button>
              <button
                type="button"
                className={`diff-mode-btn${(!isTextImage || svgCodeMode) && viewMode === "split" ? " active" : ""}`}
                onClick={() => {
                  if (isTextImage) setSvgCodeMode(true);
                  onChangeViewMode("split");
                }}
              >
                Split
              </button>
            </div>
          )}

          <button
            type="button"
            className={`icon-btn${searchOpen && hasSearchableDiff ? " active" : ""}`}
            title="Find in diff (⌘F)"
            aria-label="Find in diff"
            disabled={!hasSearchableDiff}
            onClick={() => {
              if (searchOpen) {
                setSearchOpen(false);
              } else {
                setSettingsOpen(false);
                setSearchOpen(true);
              }
            }}
          >
            <Search size={14} />
          </button>

          <button
            type="button"
            className={`icon-btn${settingsOpen ? " active" : ""}`}
            title="Diff display settings"
            aria-label="Diff display settings"
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <Settings size={14} />
          </button>

          {settingsOpen && (
            <div className="diff-settings-popover" role="dialog" aria-label="Diff Settings">
              <div>
                <div className="settings-group-label">Diff display</div>
                <div className="segmented">
                  <button
                    type="button"
                    className={`segmented-btn${viewMode === "unified" ? " active" : ""}`}
                    onClick={() => onChangeViewMode("unified")}
                  >
                    Unified
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn${viewMode === "split" ? " active" : ""}`}
                    onClick={() => onChangeViewMode("split")}
                  >
                    Split
                  </button>
                </div>
              </div>

              <div>
                <div className="settings-group-label">Whitespace</div>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={ignoreWhitespace}
                    onChange={onToggleIgnoreWhitespace}
                  />
                  Hide whitespace changes
                </label>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="diff-body">
        {searchOpen && hasSearchableDiff && (
          <div className="diff-search-box" role="search" aria-label="Find in diff">
            <input
              ref={searchInputRef}
              type="text"
              className="diff-search-input"
              placeholder="Find in diff..."
              aria-label="Find in diff"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.shiftKey) {
                    goToPrevMatch();
                  } else {
                    goToNextMatch();
                  }
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchOpen(false);
                }
              }}
            />

            {searchQuery.length > 0 && (
              <span
                className={`diff-search-count${searchResult.total === 0 ? " no-matches" : ""}`}
              >
                {searchResult.total > 0 ? currentMatchIndex + 1 : 0} /{" "}
                {searchResult.total}
              </span>
            )}

            <button
              type="button"
              className="icon-btn diff-search-btn"
              title="Previous match (⇧Enter)"
              aria-label="Previous match"
              disabled={searchResult.total === 0}
              onClick={goToPrevMatch}
            >
              <ChevronUp size={14} />
            </button>

            <button
              type="button"
              className="icon-btn diff-search-btn"
              title="Next match (Enter)"
              aria-label="Next match"
              disabled={searchResult.total === 0}
              onClick={goToNextMatch}
            >
              <ChevronDown size={14} />
            </button>

            <button
              type="button"
              className="icon-btn diff-search-btn"
              title="Close search (Esc)"
              aria-label="Close search"
              onClick={() => setSearchOpen(false)}
            >
              <X size={14} />
            </button>
          </div>
        )}

        {error ? (
          <div className="center-state">
            <FileWarning size={28} color="var(--danger-fg)" />
            <h3 className="center-state-title">Failed to load diff</h3>
            <p className="center-state-desc">{error}</p>
          </div>
        ) : loading && !displayDiff ? (
          <div className="center-state">
            <p className="center-state-desc">Loading diff...</p>
          </div>
        ) : !displayDiff ? (
          <div className="center-state">
            <FileCode2 size={28} color="var(--text-muted)" />
            <h3 className="center-state-title">{emptyTitle}</h3>
            <p className="center-state-desc">{emptyDescription}</p>
          </div>
        ) : showingImagePreview && displayDiff.imageDiff ? (
          <ImageDiffView
            imageDiff={displayDiff.imageDiff}
            filePath={displayDiff.path}
            mode={imageDiffMode}
            onForceLoad={onForceLoad}
          />
        ) : displayDiff.isBinary ? (
          <div className="center-state">
            <FileCode2 size={28} color="var(--text-muted)" />
            <h3 className="center-state-title">Binary file</h3>
            <p className="center-state-desc">
              {displayDiff.message || "Binary file cannot be displayed as text."}
            </p>
          </div>
        ) : displayDiff.isTooLarge ? (
          <div className="center-state">
            <FileWarning size={28} color="var(--warning-fg)" />
            <h3 className="center-state-title">Large diff hidden</h3>
            <p className="center-state-desc">
              {displayDiff.message || "This diff is too large to render automatically."}
            </p>
            <button type="button" className="btn" onClick={onForceLoad}>
              Load anyway
            </button>
          </div>
        ) : !displayDiff.hunks || displayDiff.hunks.length === 0 ? (
          <div className="center-state">
            <FileCode2 size={28} color="var(--text-muted)" />
            <h3 className="center-state-title">No textual diff</h3>
            <p className="center-state-desc">
              {displayDiff.message || "This file has no textual changes to display."}
            </p>
          </div>
        ) : viewMode === "unified" ? (
          <div className="diff-scroll" ref={diffScrollRef}>
            <table className="diff-table">
              <colgroup>
                <col style={{ width: "44px" }} />
                <col style={{ width: "44px" }} />
                <col style={{ width: "20px" }} />
                <col />
              </colgroup>
              <tbody>
                {paddingTop > 0 && (
                  <tr className="diff-spacer-row" aria-hidden="true">
                    <td colSpan={4} style={{ height: `${paddingTop}px` }} />
                  </tr>
                )}
                {virtualItems.map((virtualRow) => {
                  const row = unifiedRows[virtualRow.index];
                  if (!row) return null;
                  const rowKey = `${displayScrollKey}|u|${virtualRow.index}`;
                  if (row.kind === "hunk-header") {
                    return renderUnifiedHunkHeader(
                      rowKey,
                      virtualRow.index,
                      diffVirtualizer.measureElement,
                      diffHunks[row.hunkIndex]?.header ?? ""
                    );
                  }
                  return renderUnifiedLine(
                    rowKey,
                    virtualRow.index,
                    diffVirtualizer.measureElement,
                    diffHunks[row.hunkIndex],
                    row.lineIndex,
                    displayHighlighted?.[row.hunkIndex],
                    searchResult.unified?.[row.hunkIndex],
                    currentMatchIndex
                  );
                })}
                {paddingBottom > 0 && (
                  <tr className="diff-spacer-row" aria-hidden="true">
                    <td colSpan={4} style={{ height: `${paddingBottom}px` }} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="diff-scroll" ref={diffScrollRef}>
            <table className="diff-table diff-table-split">
              <colgroup>
                <col style={{ width: "44px" }} />
                <col style={{ width: "20px" }} />
                <col style={{ width: "calc(50% - 64px)" }} />
                <col style={{ width: "44px" }} />
                <col style={{ width: "20px" }} />
                <col style={{ width: "calc(50% - 64px)" }} />
              </colgroup>
              <tbody>
                {paddingTop > 0 && (
                  <tr className="diff-spacer-row" aria-hidden="true">
                    <td colSpan={6} style={{ height: `${paddingTop}px` }} />
                  </tr>
                )}
                {virtualItems.map((virtualRow) => {
                  const row = splitRows[virtualRow.index];
                  if (!row) return null;
                  const rowKey = `${displayScrollKey}|s|${virtualRow.index}`;
                  if (row.kind === "hunk-header") {
                    return renderSplitHunkHeader(
                      rowKey,
                      virtualRow.index,
                      diffVirtualizer.measureElement,
                      splitHunks[row.hunkIndex]?.hunk.header ?? ""
                    );
                  }
                  return renderSplitRow(
                    rowKey,
                    virtualRow.index,
                    diffVirtualizer.measureElement,
                    splitHunks[row.hunkIndex]?.rows[row.rowIndex],
                    searchResult.split?.[row.hunkIndex]?.[row.rowIndex],
                    currentMatchIndex
                  );
                })}
                {paddingBottom > 0 && (
                  <tr className="diff-spacer-row" aria-hidden="true">
                    <td colSpan={6} style={{ height: `${paddingBottom}px` }} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function renderUnifiedHunkHeader(
  rowKey: string,
  index: number,
  measureRef: (node: HTMLTableRowElement | null) => void,
  header: string
) {
  return (
    <tr
      key={rowKey}
      data-index={index}
      ref={measureRef}
      className="diff-hunk-row"
    >
      <td className="gutter-hunk" colSpan={2}>
        ⋯
      </td>
      <td className="diff-hunk-marker" />
      <td className="diff-hunk-code">{header}</td>
    </tr>
  );
}

function renderSplitHunkHeader(
  rowKey: string,
  index: number,
  measureRef: (node: HTMLTableRowElement | null) => void,
  header: string
) {
  return (
    <tr
      key={rowKey}
      data-index={index}
      ref={measureRef}
      className="diff-hunk-row"
    >
      <td className="gutter-hunk">⋯</td>
      <td className="diff-hunk-marker" />
      <td colSpan={4} className="diff-hunk-code">
        {header}
      </td>
    </tr>
  );
}

function renderUnifiedLine(
  rowKey: string,
  index: number,
  measureRef: (node: HTMLTableRowElement | null) => void,
  hunk: DiffHunk | undefined,
  lineIndex: number,
  highlighted: HighlightedHunk | undefined,
  hunkMatches: LineMatch[][] | undefined,
  activeMatchIndex: number
) {
  const line = hunk?.lines?.[lineIndex];
  if (!line) return null;
  const spans: RenderedSpan[] =
    highlighted?.lines[lineIndex] ??
    (line.segments && line.segments.length > 0
      ? line.segments.map((s) => ({ text: s.text, changed: s.changed }))
      : [{ text: line.content, changed: false }]);

  const rowClass =
    line.type === "add"
      ? "diff-line-row diff-line-add"
      : line.type === "del"
        ? "diff-line-row diff-line-del"
        : "diff-line-row";

  const marker = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";

  return (
    <tr key={rowKey} data-index={index} ref={measureRef} className={rowClass}>
      <td className="diff-gutter">
        {line.oldLine > 0 ? line.oldLine : ""}
      </td>
      <td className="diff-gutter">
        {line.newLine > 0 ? line.newLine : ""}
      </td>
      <td className="diff-marker">{marker}</td>
      <td className="diff-code">
        {renderSpans(spans, line.type, hunkMatches?.[lineIndex], activeMatchIndex)}
      </td>
    </tr>
  );
}

function renderSplitRow(
  rowKey: string,
  index: number,
  measureRef: (node: HTMLTableRowElement | null) => void,
  row: SplitRow | undefined,
  rowMatches: { left?: LineMatch[]; right?: LineMatch[] } | undefined,
  activeMatchIndex: number
) {
  if (!row) return null;
  const left = row.left;
  const right = row.right;
  const leftClass = !left
    ? "diff-line-empty"
    : left.line.type === "del"
      ? "diff-line-del"
      : "";
  const rightClass = !right
    ? "diff-line-empty"
    : right.line.type === "add"
      ? "diff-line-add"
      : "";

  return (
    <tr
      key={rowKey}
      data-index={index}
      ref={measureRef}
      className="diff-line-row"
    >
      <td className={`diff-gutter ${leftClass}`}>
        {left && left.line.oldLine > 0 ? left.line.oldLine : ""}
      </td>
      <td className={`diff-marker ${leftClass}`}>
        {left ? (left.line.type === "del" ? "-" : " ") : ""}
      </td>
      <td className={`diff-code ${leftClass}`}>
        {left
          ? renderSpans(
              left.spans,
              left.line.type,
              rowMatches?.left,
              activeMatchIndex
            )
          : "\u200b"}
      </td>

      <td className={`diff-gutter diff-split-divider ${rightClass}`}>
        {right && right.line.newLine > 0 ? right.line.newLine : ""}
      </td>
      <td className={`diff-marker ${rightClass}`}>
        {right ? (right.line.type === "add" ? "+" : " ") : ""}
      </td>
      <td className={`diff-code ${rightClass}`}>
        {right
          ? renderSpans(
              right.spans,
              right.line.type,
              rowMatches?.right,
              activeMatchIndex,
              row.kind !== "context"
            )
          : "\u200b"}
      </td>
    </tr>
  );
}
