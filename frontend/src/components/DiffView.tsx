import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, FileWarning, Settings } from "lucide-react";
import type {
  DiffHunk,
  DiffLine,
  DiffResult,
} from "../../bindings/mygit/internal/git/models";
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

function renderSpans(spans: RenderedSpan[], lineType: string) {
  if (
    spans.length === 0 ||
    (spans.length === 1 && spans[0].text === "")
  ) {
    return "\u200b";
  }

  return spans.map((span, idx) => {
    const style: React.CSSProperties = {};
    if (span.color) {
      style.color = span.color;
    }
    if (span.fontStyle) {
      if (span.fontStyle & 1) style.fontStyle = "italic";
      if (span.fontStyle & 2) style.fontWeight = 600;
    }
    const cls = span.changed
      ? lineType === "add"
        ? "inline-changed-add"
        : "inline-changed-del"
      : undefined;

    return (
      <span key={idx} className={cls} style={style}>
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
  emptyTitle = "No file selected",
  emptyDescription = "Select a changed file to inspect its diff.",
}: DiffViewProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [highlighted, setHighlighted] = useState<HighlightedHunk[] | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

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
        <div className="diff-scroll">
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
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="diff-scroll">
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
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function FragmentHunkUnified({
  hunk,
  highlighted,
}: {
  hunk: DiffHunk;
  highlighted?: HighlightedHunk;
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
            <td className="diff-code">{renderSpans(spans, line.type)}</td>
          </tr>
        );
      })}
    </>
  );
}

function FragmentHunkSplit({
  hunk,
  rows,
}: {
  hunk: DiffHunk;
  rows: SplitRow[];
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
              {left ? renderSpans(left.spans, left.line.type) : "\u200b"}
            </td>

            <td className={`diff-gutter diff-split-divider ${rightClass}`}>
              {right && right.line.newLine > 0 ? right.line.newLine : ""}
            </td>
            <td className={`diff-marker ${rightClass}`}>
              {right ? (right.line.type === "add" ? "+" : " ") : ""}
            </td>
            <td className={`diff-code ${rightClass}`}>
              {right ? renderSpans(right.spans, right.line.type) : "\u200b"}
            </td>
          </tr>
        );
      })}
    </>
  );
}
