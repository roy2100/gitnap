import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileWarning,
  Search,
  Settings,
  X,
} from "lucide-react";
import type {
  DiffHunk,
  DiffLine,
  DiffResult,
} from "../../bindings/mygit/internal/git/models";
import {
  buildSearchRegex,
  findLineMatches,
  splitSpansByMatches,
  type LineMatch,
  type SearchSpan,
} from "../lib/diffSearch";
import {
  highlightDiffHunks,
  type HighlightedHunk,
  type RenderedSpan,
} from "../lib/highlighter";
import { splitPath } from "./StatusBadge";

export type DiffViewMode = "unified" | "split";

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
  const [highlighted, setHighlighted] = useState<HighlightedHunk[] | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const diffScrollRef = useRef<HTMLDivElement>(null);
  const effectiveScrollKey =
    scrollResetKey ?? `${diff?.oldPath ?? ""}:${diff?.path ?? ""}`;
  const lastScrollKeyRef = useRef(effectiveScrollKey);
  const prevDiffRef = useRef(diff);
  const pendingScrollResetRef = useRef(false);

  const hasSearchableDiff = Boolean(
    !error &&
      diff &&
      !diff.isBinary &&
      !diff.isTooLarge &&
      diff.hunks &&
      diff.hunks.length > 0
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
    const hunks = diff?.hunks;
    if (!diff || !hunks || hunks.length === 0 || diff.isBinary || diff.isTooLarge) {
      setHighlighted(null);
      return;
    }

    let cancelled = false;
    // Clear stale syntax tokens immediately while keeping plain/inline segments visible.
    setHighlighted(null);

    highlightDiffHunks(hunks, diff.path)
      .then((res) => {
        if (!cancelled) {
          setHighlighted(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHighlighted(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [diff]);

  const splitHunks = useMemo(() => {
    if (viewMode !== "split" || !diff?.hunks) return [];
    return diff.hunks.map((hunk, idx) => ({
      hunk,
      rows: buildSplitRows(hunk, highlighted?.[idx]),
    }));
  }, [viewMode, diff, highlighted]);

  const searchResult = useMemo(() => {
    if (!searchOpen || !hasSearchableDiff || !diff?.hunks) {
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
      const unified = diff.hunks.map((hunk) =>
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
  }, [searchOpen, searchQuery, hasSearchableDiff, diff, viewMode, splitHunks]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [diff, viewMode, searchQuery]);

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
    if (lastScrollKeyRef.current !== effectiveScrollKey) {
      lastScrollKeyRef.current = effectiveScrollKey;
      pendingScrollResetRef.current = true;
    }

    if (diff !== prevDiffRef.current) {
      prevDiffRef.current = diff;
      if (pendingScrollResetRef.current) {
        const container = diffScrollRef.current;
        if (container) {
          container.scrollTop = 0;
          container.scrollLeft = 0;
        }
        pendingScrollResetRef.current = false;
      }
    }
  }, [effectiveScrollKey, diff]);

  useEffect(() => {
    if (
      !searchOpen ||
      !hasSearchableDiff ||
      !searchQuery ||
      searchResult.total === 0
    ) {
      return;
    }
    const container = diffScrollRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-diff-match="${currentMatchIndex}"]`
    );
    target?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [
    searchOpen,
    hasSearchableDiff,
    searchQuery,
    currentMatchIndex,
    diff,
    viewMode,
    searchResult.total,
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
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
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

  const pathDisplay = diff
    ? diff.oldPath && diff.oldPath !== diff.path
      ? `${diff.oldPath} → ${diff.path}`
      : diff.path
    : "";

  const pathParts = diff ? splitPath(diff.path) : null;

  return (
    <div className="diff-pane">
      <div className="diff-header">
        <div className="diff-filepath" title={pathDisplay}>
          {diff && pathParts ? (
            <>
              {diff.oldPath && diff.oldPath !== diff.path && (
                <span className="file-dir">{diff.oldPath} → </span>
              )}
              {pathParts.dir && <span className="file-dir">{pathParts.dir}</span>}
              <span className="file-basename">{pathParts.base}</span>
            </>
          ) : (
            "Diff"
          )}
        </div>

        <div className="diff-header-actions" ref={settingsRef}>
          {diff && !diff.isBinary && !diff.isTooLarge && (
            <span className="diff-stats">
              <span className="stat-add">+{diff.additions}</span>
              <span className="stat-del">-{diff.deletions}</span>
            </span>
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
        ) : loading && !diff ? (
          <div className="center-state">
            <p className="center-state-desc">Loading diff...</p>
          </div>
        ) : !diff ? (
          <div className="center-state">
            <FileCode2 size={28} color="var(--text-muted)" />
            <h3 className="center-state-title">{emptyTitle}</h3>
            <p className="center-state-desc">{emptyDescription}</p>
          </div>
        ) : diff.isBinary ? (
          <div className="center-state">
            <FileCode2 size={28} color="var(--text-muted)" />
            <h3 className="center-state-title">Binary file</h3>
            <p className="center-state-desc">
              {diff.message || "Binary file cannot be displayed as text."}
            </p>
          </div>
        ) : diff.isTooLarge ? (
          <div className="center-state">
            <FileWarning size={28} color="var(--warning-fg)" />
            <h3 className="center-state-title">Large diff hidden</h3>
            <p className="center-state-desc">
              {diff.message || "This diff is too large to render automatically."}
            </p>
            <button type="button" className="btn" onClick={onForceLoad}>
              Load anyway
            </button>
          </div>
        ) : !diff.hunks || diff.hunks.length === 0 ? (
          <div className="center-state">
            <FileCode2 size={28} color="var(--text-muted)" />
            <h3 className="center-state-title">No textual diff</h3>
            <p className="center-state-desc">
              {diff.message || "This file has no textual changes to display."}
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
                {diff.hunks.map((hunk, hunkIdx) => (
                  <FragmentHunkUnified
                    key={`${hunk.header}-${hunkIdx}`}
                    hunk={hunk}
                    highlighted={highlighted?.[hunkIdx]}
                    hunkMatches={searchResult.unified?.[hunkIdx]}
                    activeMatchIndex={currentMatchIndex}
                  />
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="diff-scroll" ref={diffScrollRef}>
            <table className="diff-table diff-table-split">
              <colgroup>
                <col style={{ width: "44px" }} />
                <col style={{ width: "20px" }} />
                <col style={{ width: "50%" }} />
                <col style={{ width: "44px" }} />
                <col style={{ width: "20px" }} />
                <col style={{ width: "50%" }} />
              </colgroup>
              <tbody>
                {splitHunks.map(({ hunk, rows }, hunkIdx) => (
                  <FragmentHunkSplit
                    key={`${hunk.header}-${hunkIdx}`}
                    hunk={hunk}
                    rows={rows}
                    hunkMatches={searchResult.split?.[hunkIdx]}
                    activeMatchIndex={currentMatchIndex}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function FragmentHunkUnified({
  hunk,
  highlighted,
  hunkMatches,
  activeMatchIndex,
}: {
  hunk: DiffHunk;
  highlighted?: HighlightedHunk;
  hunkMatches?: LineMatch[][];
  activeMatchIndex: number;
}) {
  const lines = hunk.lines ?? [];
  return (
    <>
      <tr className="diff-hunk-row">
        <td className="gutter-hunk" colSpan={2}>
          ⋯
        </td>
        <td className="diff-hunk-marker" />
        <td className="diff-hunk-code">{hunk.header}</td>
      </tr>
      {lines.map((line, idx) => {
        const spans: RenderedSpan[] =
          highlighted?.lines[idx] ??
          (line.segments && line.segments.length > 0
            ? line.segments.map((s) => ({ text: s.text, changed: s.changed }))
            : [{ text: line.content, changed: false }]);

        const rowClass =
          line.type === "add"
            ? "diff-line-row diff-line-add"
            : line.type === "del"
              ? "diff-line-row diff-line-del"
              : "diff-line-row";

        const marker =
          line.type === "add" ? "+" : line.type === "del" ? "-" : " ";

        return (
          <tr key={idx} className={rowClass}>
            <td className="diff-gutter">
              {line.oldLine > 0 ? line.oldLine : ""}
            </td>
            <td className="diff-gutter">
              {line.newLine > 0 ? line.newLine : ""}
            </td>
            <td className="diff-marker">{marker}</td>
            <td className="diff-code">
              {renderSpans(spans, line.type, hunkMatches?.[idx], activeMatchIndex)}
            </td>
          </tr>
        );
      })}
    </>
  );
}

function FragmentHunkSplit({
  hunk,
  rows,
  hunkMatches,
  activeMatchIndex,
}: {
  hunk: DiffHunk;
  rows: SplitRow[];
  hunkMatches?: { left?: LineMatch[]; right?: LineMatch[] }[];
  activeMatchIndex: number;
}) {
  return (
    <>
      <tr className="diff-hunk-row">
        <td className="gutter-hunk">⋯</td>
        <td className="diff-hunk-marker" />
        <td colSpan={4} className="diff-hunk-code">
          {hunk.header}
        </td>
      </tr>
      {rows.map((row, idx) => {
        const left = row.left;
        const right = row.right;
        const rowMatches = hunkMatches?.[idx];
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
          <tr key={idx} className="diff-line-row">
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
      })}
    </>
  );
}
