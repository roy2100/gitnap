import { For, computed, shallowEqual, signal, type Context, type ReadonlySignal } from "underreact";
import type {
  DiffHunk,
  DiffLine,
  DiffResult,
} from "../../bindings/gitnap/internal/git/models";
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
import { createVirtualizer } from "../lib/virtualizer";
import {
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileWarning,
  Image as ImageIcon,
  Search,
  Settings,
  X,
} from "./Icons";
import { ImageDiffView, type ImageDiffMode } from "./ImageDiffView";
import { splitPath } from "./StatusBadge";

export type DiffViewMode = "unified" | "split";

type UnifiedVRow =
  | { kind: "hunk-header"; hunkIndex: number }
  | { kind: "line"; hunkIndex: number; lineIndex: number };

type SplitVRow =
  | { kind: "hunk-header"; hunkIndex: number }
  | { kind: "split"; hunkIndex: number; rowIndex: number };

interface DiffViewProps {
  diff: ReadonlySignal<DiffResult | null>;
  loading: ReadonlySignal<boolean>;
  error: ReadonlySignal<string>;
  viewMode: ReadonlySignal<DiffViewMode>;
  ignoreWhitespace: ReadonlySignal<boolean>;
  onChangeViewMode: (mode: DiffViewMode) => void;
  onToggleIgnoreWhitespace: () => void;
  onForceLoad: () => void;
  scrollResetKey?: ReadonlySignal<string>;
  emptyTitle?: ReadonlySignal<string> | string;
  emptyDescription?: ReadonlySignal<string> | string;
}

interface SplitSide {
  line: DiffLine;
  lineIndex: number;
}

interface SplitRow {
  kind: "context" | "pair";
  left?: SplitSide;
  right?: SplitSide;
}

function buildSplitRows(hunk: DiffHunk): SplitRow[] {
  const lines = hunk.lines ?? [];
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "context") {
      const side: SplitSide = { line, lineIndex: i };
      rows.push({
        kind: "context",
        left: side,
        right: side,
      });
      i++;
      continue;
    }

    const dels: SplitSide[] = [];
    while (i < lines.length && lines[i].type === "del") {
      dels.push({ line: lines[i], lineIndex: i });
      i++;
    }

    const adds: SplitSide[] = [];
    while (i < lines.length && lines[i].type === "add") {
      adds.push({ line: lines[i], lineIndex: i });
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

function resolveLineSpans(
  highlightedSpans: RenderedSpan[] | null,
  line: DiffLine
): RenderedSpan[] {
  if (highlightedSpans) return highlightedSpans;
  if (line.segments && line.segments.length > 0) {
    return line.segments.map((s) => ({ text: s.text, changed: s.changed }));
  }
  return [{ text: line.content, changed: false }];
}

function renderSpans(
  spans: RenderedSpan[],
  lineType: string,
  matches?: LineMatch[],
  activeMatchIndex?: number,
  attachAnchor = true
) {
  if (spans.length === 0 || (spans.length === 1 && spans[0].text === "")) {
    return "\u200b";
  }

  const finalSpans: SearchSpan[] = splitSpansByMatches(spans, matches);

  return finalSpans.map((span) => {
    const style: Record<string, string> = {};
    if (span.color) {
      style.color = span.color;
    }
    if (span.fontStyle) {
      if (span.fontStyle & 1) style.fontStyle = "italic";
      if (span.fontStyle & 2) style.fontWeight = "600";
    }
    const classes: string[] = [];
    if (span.changed) {
      classes.push(
        lineType === "add" ? "inline-changed-add" : "inline-changed-del"
      );
    }
    if (span.matchIndex !== undefined) {
      classes.push("diff-search-match");
      if (span.matchIndex === activeMatchIndex) {
        classes.push("diff-search-match-active");
      }
    }

    return (
      <span
        className={classes.length > 0 ? classes.join(" ") : undefined}
        style={Object.keys(style).length > 0 ? style : undefined}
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

export function DiffView(props: DiffViewProps, ctx: Context) {
  const settingsOpen = signal(false);
  const searchOpen = signal(false);
  const searchQuery = signal("");
  const activeMatchIndex = signal(0);
  const imageDiffMode = signal<ImageDiffMode>("two-up");
  const svgCodeMode = signal(false);

  let settingsEl: HTMLDivElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  const diffScrollEl = signal<HTMLDivElement | null>(null);

  const effectiveScrollKey = computed(() => {
    if (props.scrollResetKey) return props.scrollResetKey.get();
    const d = props.diff.get();
    return `${d?.oldPath ?? ""}:${d?.path ?? ""}`;
  });

  const initialDiff = props.diff.peek();
  const rendered = signal<RenderedDiff>({
    diff: initialDiff,
    scrollKey: effectiveScrollKey.peek(),
    highlighted: isHighlightableDiff(initialDiff)
      ? getCachedHighlight(initialDiff.hunks)
      : null,
  });

  const displayState = computed(() => {
    const diff = props.diff.get();
    const error = props.error.get();
    const scrollKey = effectiveScrollKey.get();
    const cur = rendered.get();
    const propCachedHighlight = isHighlightableDiff(diff)
      ? getCachedHighlight(diff.hunks)
      : null;
    const canSwapImmediately =
      Boolean(error) ||
      !isHighlightableDiff(diff) ||
      propCachedHighlight !== null ||
      !isHighlightableDiff(cur.diff);

    if (cur.diff === diff) {
      return {
        diff: cur.diff,
        scrollKey,
        highlighted: cur.highlighted ?? propCachedHighlight,
      };
    }
    if (canSwapImmediately) {
      return {
        diff,
        scrollKey,
        highlighted: propCachedHighlight,
      };
    }
    // Brief hold window while the worker highlights the new file's first viewport,
    // so both diff content and syntax colors swap atomically without a plain-text flash.
    return {
      diff: cur.diff,
      scrollKey: cur.scrollKey,
      highlighted: cur.highlighted,
    };
  });

  const displayDiff = computed(() => displayState.get().diff);
  const displayScrollKey = computed(() => displayState.get().scrollKey);
  const displayHighlighted = computed(() => displayState.get().highlighted);

  const hasImagePreview = computed(() =>
    Boolean(!props.error.get() && displayDiff.get()?.imageDiff)
  );
  const isTextImage = computed(() => {
    const d = displayDiff.get();
    return Boolean(hasImagePreview.get() && d && !d.isBinary);
  });
  const showingImagePreview = computed(() => {
    const d = displayDiff.get();
    return Boolean(hasImagePreview.get() && (d?.isBinary || !svgCodeMode.get()));
  });
  const canCompareImageModes = computed(() => {
    const d = displayDiff.get();
    return Boolean(
      showingImagePreview.get() &&
        d?.imageDiff &&
        !d.imageDiff.tooLarge &&
        d.imageDiff.old &&
        d.imageDiff.new
    );
  });
  const hasSearchableDiff = computed(() => {
    const d = displayDiff.get();
    return Boolean(
      !props.error.get() &&
        d &&
        !showingImagePreview.get() &&
        !d.isBinary &&
        !d.isTooLarge &&
        d.hunks &&
        d.hunks.length > 0
    );
  });

  // Close settings popover on outside click / Escape
  ctx.watch(
    settingsOpen,
    (isOpen, onCleanup) => {
      if (!isOpen) return;
      const handleMouseDown = (e: MouseEvent) => {
        if (settingsEl && !settingsEl.contains(e.target as Node)) {
          settingsOpen.set(false);
        }
      };
      const handleKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") settingsOpen.set(false);
      };
      document.addEventListener("mousedown", handleMouseDown);
      document.addEventListener("keydown", handleKey);
      onCleanup(() => {
        document.removeEventListener("mousedown", handleMouseDown);
        document.removeEventListener("keydown", handleKey);
      });
    },
    { immediate: false }
  );

  // Subscribe to async Shiki syntax highlighting with 32ms hold window
  ctx.watch(
    () => ({
      diff: props.diff.get(),
      scrollKey: effectiveScrollKey.get(),
      error: props.error.get(),
    }),
    ({ diff, scrollKey, error }, onCleanup) => {
      if (error || !isHighlightableDiff(diff)) {
        rendered.set({ diff, scrollKey, highlighted: null });
        return;
      }

      const cached = getCachedHighlight(diff.hunks);
      if (cached) {
        rendered.set({ diff, scrollKey, highlighted: cached });
        return;
      }

      const prevDiff = rendered.peek().diff;
      const shouldHold = isHighlightableDiff(prevDiff) && prevDiff !== diff;

      if (!shouldHold) {
        rendered.set({ diff, scrollKey, highlighted: null });
      }

      let firstBatchArrived = false;
      let holdTimer: ReturnType<typeof setTimeout> | null = null;
      let disposed = false;

      const cancel = subscribeHighlightDiffHunks(diff.hunks!, diff.path, (hl) => {
        if (disposed) return;
        firstBatchArrived = true;
        if (holdTimer !== null) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
        rendered.set({ diff, scrollKey, highlighted: hl });
      });

      if (shouldHold && !firstBatchArrived) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          if (!disposed && !firstBatchArrived) {
            rendered.set({ diff, scrollKey, highlighted: null });
          }
        }, HIGHLIGHT_HOLD_MS);
      }

      onCleanup(() => {
        disposed = true;
        if (holdTimer !== null) {
          clearTimeout(holdTimer);
        }
        cancel();
      });
    },
    { immediate: true }
  );

  let diffRevCounter = 0;
  let lastRevDiff: DiffResult | null = displayDiff.peek();
  const diffRevision = computed(() => {
    const d = displayDiff.get();
    if (d !== lastRevDiff) {
      lastRevDiff = d;
      diffRevCounter += 1;
    }
    return diffRevCounter;
  });

  const splitHunks = computed(() => {
    const mode = props.viewMode.get();
    const d = displayDiff.get();
    if (mode !== "split" || !d?.hunks) return [];
    return d.hunks.map((hunk) => ({
      hunk,
      rows: buildSplitRows(hunk),
    }));
  });

  const unifiedRows = computed<UnifiedVRow[]>(() => {
    const mode = props.viewMode.get();
    const d = displayDiff.get();
    if (mode !== "unified" || !d?.hunks) return [];
    const hunks = d.hunks;
    const rows: UnifiedVRow[] = [];
    for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex++) {
      rows.push({ kind: "hunk-header", hunkIndex });
      const lines = hunks[hunkIndex].lines ?? [];
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        rows.push({ kind: "line", hunkIndex, lineIndex });
      }
    }
    return rows;
  });

  const splitRows = computed<SplitVRow[]>(() => {
    const mode = props.viewMode.get();
    if (mode !== "split") return [];
    const sh = splitHunks.get();
    const rows: SplitVRow[] = [];
    for (let hunkIndex = 0; hunkIndex < sh.length; hunkIndex++) {
      rows.push({ kind: "hunk-header", hunkIndex });
      const hunkRows = sh[hunkIndex].rows;
      for (let rowIndex = 0; rowIndex < hunkRows.length; rowIndex++) {
        rows.push({ kind: "split", hunkIndex, rowIndex });
      }
    }
    return rows;
  });

  const activeRows = computed<(UnifiedVRow | SplitVRow)[]>(() =>
    props.viewMode.get() === "unified" ? unifiedRows.get() : splitRows.get()
  );

  const diffVirtualizer = createVirtualizer<HTMLDivElement, HTMLTableRowElement>(
    () => {
      const rows = activeRows.get();
      const rev = diffRevision.get();
      const mode = props.viewMode.get();
      return {
        count: rows.length,
        getScrollElement: () => diffScrollEl.get(),
        getItemKey: (index) => `${rev}|${mode}|${index}`,
        estimateSize: (index) =>
          rows[index]?.kind === "hunk-header" ? 28 : 22,
        overscan: 15,
      };
    },
    ctx
  );

  // Re-measure wrapped lines when scroll container width changes
  ctx.watch(
    diffScrollEl,
    (el, onCleanup) => {
      if (!el || typeof ResizeObserver === "undefined") return;
      let lastWidth = el.clientWidth;
      const ro = new ResizeObserver(() => {
        const nextWidth = el.clientWidth;
        if (nextWidth !== lastWidth) {
          lastWidth = nextWidth;
          diffVirtualizer.measure();
        }
      });
      ro.observe(el);
      onCleanup(() => ro.disconnect());
    },
    { immediate: true }
  );

  const searchResult = computed(() => {
    const isOpen = searchOpen.get();
    const searchable = hasSearchableDiff.get();
    const d = displayDiff.get();
    const q = searchQuery.get();
    const mode = props.viewMode.get();
    const sh = splitHunks.get();

    if (!isOpen || !searchable || !d?.hunks) {
      return {
        total: 0,
        unified: null as LineMatch[][][] | null,
        split: null as { left?: LineMatch[]; right?: LineMatch[] }[][] | null,
      };
    }

    const regex = buildSearchRegex(q);
    if (!regex) {
      return {
        total: 0,
        unified: null as LineMatch[][][] | null,
        split: null as { left?: LineMatch[]; right?: LineMatch[] }[][] | null,
      };
    }

    let total = 0;

    if (mode === "unified") {
      const unified = d.hunks.map((hunk) =>
        (hunk.lines ?? []).map((line) => {
          const m = findLineMatches(line.content, regex, total);
          total += m.length;
          return m;
        })
      );
      return { total, unified, split: null };
    }

    const split = sh.map(({ rows }) =>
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
  });

  // Reset active match index when diff, mode, or query changes
  ctx.watch(
    () => [displayDiff.get(), props.viewMode.get(), searchQuery.get()] as const,
    () => {
      activeMatchIndex.set(0);
    },
    { immediate: false }
  );

  const currentMatchIndex = computed(() => {
    const total = searchResult.get().total;
    const idx = activeMatchIndex.get();
    return total > 0 && idx < total ? idx : 0;
  });

  // Focus search input when opening search
  ctx.watch(
    () => searchOpen.get() && hasSearchableDiff.get(),
    (active) => {
      if (active) {
        searchInputEl?.focus();
        searchInputEl?.select();
      }
    },
    { immediate: false, flush: "post" }
  );

  // Reset scroll position when switching files
  let lastScrollKey = displayScrollKey.peek();
  let prevDiff = displayDiff.peek();
  let pendingScrollReset = false;

  ctx.watch(
    () => ({ sk: displayScrollKey.get(), d: displayDiff.get() }),
    ({ sk, d }) => {
      if (lastScrollKey !== sk) {
        lastScrollKey = sk;
        pendingScrollReset = true;
      }
      if (d !== prevDiff) {
        prevDiff = d;
        if (pendingScrollReset) {
          diffVirtualizer.resetScroll();
          pendingScrollReset = false;
        }
      }
    },
    { immediate: false }
  );

  const matchRowIndices = computed<number[]>(() => {
    const isOpen = searchOpen.get();
    const searchable = hasSearchableDiff.get();
    const sr = searchResult.get();
    const mode = props.viewMode.get();

    if (!isOpen || !searchable || sr.total === 0) {
      return [];
    }
    const out: number[] = [];
    if (mode === "unified" && sr.unified) {
      let rowIdx = 0;
      for (const hunkMatches of sr.unified) {
        rowIdx += 1;
        for (const lineMatches of hunkMatches) {
          for (let k = 0; k < lineMatches.length; k++) {
            out.push(rowIdx);
          }
          rowIdx += 1;
        }
      }
    } else if (mode === "split" && sr.split) {
      let rowIdx = 0;
      for (const hunkRows of sr.split) {
        rowIdx += 1;
        for (const rowMatches of hunkRows) {
          for (let k = 0; k < (rowMatches.left?.length ?? 0); k++) {
            out.push(rowIdx);
          }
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
  });

  // Scroll active match into view
  ctx.watch(
    () => ({
      open: searchOpen.get(),
      searchable: hasSearchableDiff.get(),
      query: searchQuery.get(),
      idx: currentMatchIndex.get(),
      total: searchResult.get().total,
      indices: matchRowIndices.get(),
    }),
    ({ open, searchable, query, idx, total, indices }) => {
      if (!open || !searchable || !query || total === 0) return;
      const rowIndex = indices[idx];
      if (rowIndex === undefined) return;
      diffVirtualizer.scrollToIndex(rowIndex, { align: "center" });
    },
    { immediate: false, equals: shallowEqual }
  );

  const goToNextMatch = () => {
    const total = searchResult.peek().total;
    if (total === 0) return;
    activeMatchIndex.update((prev) => (prev + 1) % total);
  };

  const goToPrevMatch = () => {
    const total = searchResult.peek().total;
    if (total === 0) return;
    activeMatchIndex.update((prev) => (prev - 1 + total) % total);
  };

  // Cmd+F, Cmd+G, Escape keyboard shortcuts
  const handleWindowKeyDown = (e: KeyboardEvent) => {
    if (
      (e.metaKey || e.ctrlKey) &&
      !e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "f"
    ) {
      if (!hasSearchableDiff.peek() || document.querySelector(".modal-backdrop")) {
        return;
      }
      e.preventDefault();
      settingsOpen.set(false);
      searchOpen.set(true);
      queueMicrotask(() => {
        searchInputEl?.focus();
        searchInputEl?.select();
      });
      return;
    }

    if (!searchOpen.peek() || !hasSearchableDiff.peek()) return;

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
      !settingsOpen.peek() &&
      !document.querySelector(".modal-backdrop") &&
      !document.querySelector(".repo-popover")
    ) {
      e.preventDefault();
      searchOpen.set(false);
    }
  };
  window.addEventListener("keydown", handleWindowKeyDown);
  ctx.defer(() => window.removeEventListener("keydown", handleWindowKeyDown));

  const paddingTop = computed(() => {
    const items = diffVirtualizer.virtualItems.get();
    return items.length > 0 ? items[0].start : 0;
  });

  const paddingBottom = computed(() => {
    const items = diffVirtualizer.virtualItems.get();
    if (items.length === 0) return 0;
    return Math.max(
      0,
      diffVirtualizer.totalSize.get() - items[items.length - 1].end
    );
  });

  const getEmptyTitle = () =>
    typeof props.emptyTitle === "string"
      ? props.emptyTitle
      : props.emptyTitle
        ? props.emptyTitle.get()
        : "No file selected";

  const getEmptyDesc = () =>
    typeof props.emptyDescription === "string"
      ? props.emptyDescription
      : props.emptyDescription
        ? props.emptyDescription.get()
        : "Select a changed file to inspect its diff.";

  const imageDiffSignal = computed(() => displayDiff.get()!.imageDiff!);
  const imagePathSignal = computed(() => displayDiff.get()?.path ?? "");

  type DiffBodyKind =
    | "error"
    | "loading"
    | "empty"
    | "image"
    | "binary"
    | "too-large"
    | "no-hunks"
    | "unified"
    | "split";

  const diffBodyKind = computed<DiffBodyKind>(() => {
    if (props.error.get()) return "error";
    const d = displayDiff.get();
    if (!d) return props.loading.get() ? "loading" : "empty";
    if (showingImagePreview.get() && d.imageDiff) return "image";
    if (d.isBinary) return "binary";
    if (d.isTooLarge) return "too-large";
    if (!d.hunks || d.hunks.length === 0) return "no-hunks";
    return props.viewMode.get() === "unified" ? "unified" : "split";
  });

  return (
    <div className="diff-pane">
      <div className="diff-header">
        <div
          className="diff-filepath"
          title={() => {
            const d = displayDiff.get();
            if (!d) return "";
            return d.oldPath && d.oldPath !== d.path
              ? `${d.oldPath} → ${d.path}`
              : d.path;
          }}
        >
          {() => {
            const d = displayDiff.get();
            if (!d) return "Diff";
            const parts = splitPath(d.path);
            const imgPreview = hasImagePreview.get();
            return (
              <>
                {imgPreview ? (
                  <ImageIcon
                    size={14}
                    className="diff-filepath-icon"
                    aria-hidden="true"
                  />
                ) : (
                  <FileCode2
                    size={14}
                    className="diff-filepath-icon"
                    aria-hidden="true"
                  />
                )}
                <span className="diff-filepath-text">
                  {d.oldPath && d.oldPath !== d.path && (
                    <span className="file-dir">{d.oldPath} → </span>
                  )}
                  {parts.dir && <span className="file-dir">{parts.dir}</span>}
                  <span className="file-basename">{parts.base}</span>
                </span>
              </>
            );
          }}
        </div>

        <div
          className="diff-header-actions"
          ref={(el) => {
            settingsEl = el;
          }}
        >
          {() => {
            const d = displayDiff.get();
            if (!d || d.isBinary || d.isTooLarge) return null;
            return (
              <span className="diff-stats">
                <span className="stat-pill stat-add">+{d.additions}</span>
                <span className="stat-pill stat-del">-{d.deletions}</span>
              </span>
            );
          }}

          {() => {
            if (!canCompareImageModes.get()) return null;
            return (
              <div
                className="diff-mode-segmented"
                role="group"
                aria-label="Image diff mode"
              >
                <button
                  type="button"
                  className={() =>
                    `diff-mode-btn${imageDiffMode.get() === "two-up" ? " active" : ""}`
                  }
                  onClick={() => imageDiffMode.set("two-up")}
                >
                  2-up
                </button>
                <button
                  type="button"
                  className={() =>
                    `diff-mode-btn${imageDiffMode.get() === "swipe" ? " active" : ""}`
                  }
                  onClick={() => imageDiffMode.set("swipe")}
                >
                  Swipe
                </button>
                <button
                  type="button"
                  className={() =>
                    `diff-mode-btn${imageDiffMode.get() === "onion" ? " active" : ""}`
                  }
                  onClick={() => imageDiffMode.set("onion")}
                >
                  Onion
                </button>
              </div>
            );
          }}

          {() => {
            if (showingImagePreview.get() && !isTextImage.get()) return null;
            const textImg = isTextImage.get();
            return (
              <div
                className="diff-mode-segmented"
                role="group"
                aria-label="Diff view mode"
              >
                {textImg && (
                  <button
                    type="button"
                    className={() =>
                      `diff-mode-btn${!svgCodeMode.get() ? " active" : ""}`
                    }
                    onClick={() => svgCodeMode.set(false)}
                  >
                    Preview
                  </button>
                )}
                <button
                  type="button"
                  className={() =>
                    `diff-mode-btn${(!textImg || svgCodeMode.get()) && props.viewMode.get() === "unified" ? " active" : ""}`
                  }
                  onClick={() => {
                    if (textImg) svgCodeMode.set(true);
                    props.onChangeViewMode("unified");
                  }}
                >
                  Unified
                </button>
                <button
                  type="button"
                  className={() =>
                    `diff-mode-btn${(!textImg || svgCodeMode.get()) && props.viewMode.get() === "split" ? " active" : ""}`
                  }
                  onClick={() => {
                    if (textImg) svgCodeMode.set(true);
                    props.onChangeViewMode("split");
                  }}
                >
                  Split
                </button>
              </div>
            );
          }}

          <button
            type="button"
            className={() =>
              `icon-btn${searchOpen.get() && hasSearchableDiff.get() ? " active" : ""}`
            }
            title="Find in diff (⌘F)"
            aria-label="Find in diff"
            disabled={() => !hasSearchableDiff.get()}
            onClick={() => {
              if (searchOpen.peek()) {
                searchOpen.set(false);
              } else {
                settingsOpen.set(false);
                searchOpen.set(true);
              }
            }}
          >
            <Search size={14} />
          </button>

          <button
            type="button"
            className={() => `icon-btn${settingsOpen.get() ? " active" : ""}`}
            title="Diff display settings"
            aria-label="Diff display settings"
            onClick={() => settingsOpen.update((prev) => !prev)}
          >
            <Settings size={14} />
          </button>

          {() => {
            if (!settingsOpen.get()) return null;
            return (
              <div
                className="diff-settings-popover"
                role="dialog"
                aria-label="Diff Settings"
              >
                <div>
                  <div className="settings-group-label">Diff display</div>
                  <div className="segmented">
                    <button
                      type="button"
                      className={() =>
                        `segmented-btn${props.viewMode.get() === "unified" ? " active" : ""}`
                      }
                      onClick={() => props.onChangeViewMode("unified")}
                    >
                      Unified
                    </button>
                    <button
                      type="button"
                      className={() =>
                        `segmented-btn${props.viewMode.get() === "split" ? " active" : ""}`
                      }
                      onClick={() => props.onChangeViewMode("split")}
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
                      checked={props.ignoreWhitespace}
                      onChange={props.onToggleIgnoreWhitespace}
                    />
                    Hide whitespace changes
                  </label>
                </div>
              </div>
            );
          }}
        </div>
      </div>

      <div className="diff-body">
        {() => {
          if (!searchOpen.get() || !hasSearchableDiff.get()) return null;
          return (
            <div
              className="diff-search-box"
              role="search"
              aria-label="Find in diff"
            >
              <input
                ref={(el) => {
                  searchInputEl = el;
                }}
                type="text"
                className="diff-search-input"
                placeholder="Find in diff..."
                aria-label="Find in diff"
                value={searchQuery}
                onInput={(e) =>
                  searchQuery.set((e.currentTarget as HTMLInputElement).value)
                }
                onKeyDown={(e) => {
                  if (e.isComposing) return;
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
                    searchOpen.set(false);
                  }
                }}
              />

              {() => {
                if (searchQuery.get().length === 0) return null;
                const total = searchResult.get().total;
                const curIdx = currentMatchIndex.get();
                return (
                  <span
                    className={`diff-search-count${total === 0 ? " no-matches" : ""}`}
                  >
                    {total > 0 ? curIdx + 1 : 0} / {total}
                  </span>
                );
              }}

              <button
                type="button"
                className="icon-btn diff-search-btn"
                title="Previous match (⇧Enter)"
                aria-label="Previous match"
                disabled={() => searchResult.get().total === 0}
                onClick={goToPrevMatch}
              >
                <ChevronUp size={14} />
              </button>

              <button
                type="button"
                className="icon-btn diff-search-btn"
                title="Next match (Enter)"
                aria-label="Next match"
                disabled={() => searchResult.get().total === 0}
                onClick={goToNextMatch}
              >
                <ChevronDown size={14} />
              </button>

              <button
                type="button"
                className="icon-btn diff-search-btn"
                title="Close search (Esc)"
                aria-label="Close search"
                onClick={() => searchOpen.set(false)}
              >
                <X size={14} />
              </button>
            </div>
          );
        }}

        {() => {
          const kind = diffBodyKind.get();
          if (kind === "error") {
            diffScrollEl.set(null);
            return (
              <div className="center-state">
                <FileWarning size={28} color="var(--danger-fg)" />
                <h3 className="center-state-title">Failed to load diff</h3>
                <p className="center-state-desc">{props.error}</p>
              </div>
            );
          }

          if (kind === "loading") {
            diffScrollEl.set(null);
            return (
              <div className="center-state">
                <p className="center-state-desc">Loading diff...</p>
              </div>
            );
          }

          if (kind === "empty") {
            diffScrollEl.set(null);
            return (
              <div className="center-state">
                <FileCode2 size={28} color="var(--text-muted)" />
                <h3 className="center-state-title">{getEmptyTitle}</h3>
                <p className="center-state-desc">{getEmptyDesc}</p>
              </div>
            );
          }

          if (kind === "image") {
            diffScrollEl.set(null);
            return (
              <ImageDiffView
                imageDiff={imageDiffSignal}
                filePath={imagePathSignal}
                mode={imageDiffMode}
                onForceLoad={props.onForceLoad}
              />
            );
          }

          if (kind === "binary") {
            diffScrollEl.set(null);
            return (
              <div className="center-state">
                <FileCode2 size={28} color="var(--text-muted)" />
                <h3 className="center-state-title">Binary file</h3>
                <p className="center-state-desc">
                  {() =>
                    displayDiff.get()?.message ||
                    "Binary file cannot be displayed as text."
                  }
                </p>
              </div>
            );
          }

          if (kind === "too-large") {
            diffScrollEl.set(null);
            return (
              <div className="center-state">
                <FileWarning size={28} color="var(--warning-fg)" />
                <h3 className="center-state-title">Large diff hidden</h3>
                <p className="center-state-desc">
                  {() =>
                    displayDiff.get()?.message ||
                    "This diff is too large to render automatically."
                  }
                </p>
                <button
                  type="button"
                  className="btn"
                  onClick={props.onForceLoad}
                >
                  Load anyway
                </button>
              </div>
            );
          }

          if (kind === "no-hunks") {
            diffScrollEl.set(null);
            return (
              <div className="center-state">
                <FileCode2 size={28} color="var(--text-muted)" />
                <h3 className="center-state-title">No textual diff</h3>
                <p className="center-state-desc">
                  {() =>
                    displayDiff.get()?.message ||
                    "This file has no textual changes to display."
                  }
                </p>
              </div>
            );
          }

          if (kind === "unified") {
            return (
              <div
                className="diff-scroll"
                ref={(el) => {
                  diffScrollEl.set(el);
                }}
              >
                <table className="diff-table">
                  <colgroup>
                    <col style={{ width: "44px" }} />
                    <col style={{ width: "44px" }} />
                    <col style={{ width: "20px" }} />
                    <col />
                  </colgroup>
                  <tbody>
                    {() => {
                      const pt = paddingTop.get();
                      if (pt <= 0) return null;
                      return (
                        <tr className="diff-spacer-row" aria-hidden="true">
                          <td colspan={4} style={{ height: `${pt}px` }} />
                        </tr>
                      );
                    }}
                    <For
                      each={diffVirtualizer.virtualItems}
                      key={(v) => `${diffRevision.peek()}|u|${v.index}`}
                    >
                      {(vItem, itemCtx) => {
                        const idx = vItem.peek().index;
                        const row = unifiedRows.peek()[idx];
                        if (!row) return null;
                        if (row.kind === "hunk-header") {
                          const header =
                            displayDiff.peek()?.hunks?.[row.hunkIndex]?.header ??
                            "";
                          return (
                            <tr
                              data-index={idx}
                              ref={(el) =>
                                diffVirtualizer.bindMeasureElement(el, itemCtx)
                              }
                              className="diff-hunk-row"
                            >
                              <td className="gutter-hunk" colspan={2}>
                                ⋯
                              </td>
                              <td className="diff-hunk-marker" />
                              <td className="diff-hunk-code">{header}</td>
                            </tr>
                          );
                        }

                        const hunk = displayDiff.peek()?.hunks?.[row.hunkIndex];
                        const line = hunk?.lines?.[row.lineIndex];
                        if (!line) return null;

                        const rowClass =
                          line.type === "add"
                            ? "diff-line-row diff-line-add"
                            : line.type === "del"
                              ? "diff-line-row diff-line-del"
                              : "diff-line-row";
                        const marker =
                          line.type === "add"
                            ? "+"
                            : line.type === "del"
                              ? "-"
                              : " ";

                        const rowHlSpans = computed(
                          () =>
                            displayHighlighted.get()?.[row.hunkIndex]?.lines[
                              row.lineIndex
                            ] ?? null
                        );
                        const rowMatches = computed(
                          () =>
                            searchResult.get().unified?.[row.hunkIndex]?.[
                              row.lineIndex
                            ]
                        );
                        const rowActiveMatch = computed(() =>
                          rowMatches.get()?.length ? currentMatchIndex.get() : -1
                        );

                        return (
                          <tr
                            data-index={idx}
                            ref={(el) =>
                              diffVirtualizer.bindMeasureElement(el, itemCtx)
                            }
                            className={rowClass}
                          >
                            <td className="diff-gutter">
                              {line.oldLine > 0 ? line.oldLine : ""}
                            </td>
                            <td className="diff-gutter">
                              {line.newLine > 0 ? line.newLine : ""}
                            </td>
                            <td className="diff-marker">{marker}</td>
                            <td className="diff-code">
                              {() => {
                                const spans = resolveLineSpans(
                                  rowHlSpans.get(),
                                  line
                                );
                                return renderSpans(
                                  spans,
                                  line.type,
                                  rowMatches.get(),
                                  rowActiveMatch.get()
                                );
                              }}
                            </td>
                          </tr>
                        );
                      }}
                    </For>
                    {() => {
                      const pb = paddingBottom.get();
                      if (pb <= 0) return null;
                      return (
                        <tr className="diff-spacer-row" aria-hidden="true">
                          <td colspan={4} style={{ height: `${pb}px` }} />
                        </tr>
                      );
                    }}
                  </tbody>
                </table>
              </div>
            );
          }

          return (
            <div
              className="diff-scroll"
              ref={(el) => {
                diffScrollEl.set(el);
              }}
            >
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
                  {() => {
                    const pt = paddingTop.get();
                    if (pt <= 0) return null;
                    return (
                      <tr className="diff-spacer-row" aria-hidden="true">
                        <td colspan={6} style={{ height: `${pt}px` }} />
                      </tr>
                    );
                  }}
                  <For
                    each={diffVirtualizer.virtualItems}
                    key={(v) => `${diffRevision.peek()}|s|${v.index}`}
                  >
                    {(vItem, itemCtx) => {
                      const idx = vItem.peek().index;
                      const row = splitRows.peek()[idx];
                      if (!row) return null;
                      if (row.kind === "hunk-header") {
                        const header =
                          splitHunks.peek()[row.hunkIndex]?.hunk.header ?? "";
                        return (
                          <tr
                            data-index={idx}
                            ref={(el) =>
                              diffVirtualizer.bindMeasureElement(el, itemCtx)
                            }
                            className="diff-hunk-row"
                          >
                            <td className="gutter-hunk">⋯</td>
                            <td className="diff-hunk-marker" />
                            <td colspan={4} className="diff-hunk-code">
                              {header}
                            </td>
                          </tr>
                        );
                      }

                      const initSplitRow =
                        splitHunks.peek()[row.hunkIndex]?.rows[row.rowIndex];
                      if (!initSplitRow) return null;
                      const leftSide = initSplitRow.left;
                      const rightSide = initSplitRow.right;
                      const leftClass = !leftSide
                        ? "diff-line-empty"
                        : leftSide.line.type === "del"
                          ? "diff-line-del"
                          : "";
                      const rightClass = !rightSide
                        ? "diff-line-empty"
                        : rightSide.line.type === "add"
                          ? "diff-line-add"
                          : "";

                      const leftHlSpans = leftSide
                        ? computed(
                            () =>
                              displayHighlighted.get()?.[row.hunkIndex]?.lines[
                                leftSide.lineIndex
                              ] ?? null
                          )
                        : null;
                      const rightHlSpans = rightSide
                        ? computed(
                            () =>
                              displayHighlighted.get()?.[row.hunkIndex]?.lines[
                                rightSide.lineIndex
                              ] ?? null
                          )
                        : null;
                      const leftMatches = leftSide
                        ? computed(
                            () =>
                              searchResult.get().split?.[row.hunkIndex]?.[
                                row.rowIndex
                              ]?.left
                          )
                        : null;
                      const rightMatches = rightSide
                        ? computed(
                            () =>
                              searchResult.get().split?.[row.hunkIndex]?.[
                                row.rowIndex
                              ]?.right
                          )
                        : null;
                      const leftActiveMatch = leftMatches
                        ? computed(() =>
                            leftMatches.get()?.length
                              ? currentMatchIndex.get()
                              : -1
                          )
                        : null;
                      const rightActiveMatch = rightMatches
                        ? computed(() =>
                            rightMatches.get()?.length
                              ? currentMatchIndex.get()
                              : -1
                          )
                        : null;

                      return (
                        <tr
                          data-index={idx}
                          ref={(el) =>
                            diffVirtualizer.bindMeasureElement(el, itemCtx)
                          }
                          className="diff-line-row"
                        >
                          <td className={`diff-gutter ${leftClass}`}>
                            {leftSide && leftSide.line.oldLine > 0
                              ? leftSide.line.oldLine
                              : ""}
                          </td>
                          <td className={`diff-marker ${leftClass}`}>
                            {leftSide
                              ? leftSide.line.type === "del"
                                ? "-"
                                : " "
                              : ""}
                          </td>
                          <td className={`diff-code ${leftClass}`}>
                            {leftSide
                              ? () =>
                                  renderSpans(
                                    resolveLineSpans(
                                      leftHlSpans!.get(),
                                      leftSide.line
                                    ),
                                    leftSide.line.type,
                                    leftMatches!.get(),
                                    leftActiveMatch!.get()
                                  )
                              : "\u200b"}
                          </td>

                          <td
                            className={`diff-gutter diff-split-divider ${rightClass}`}
                          >
                            {rightSide && rightSide.line.newLine > 0
                              ? rightSide.line.newLine
                              : ""}
                          </td>
                          <td className={`diff-marker ${rightClass}`}>
                            {rightSide
                              ? rightSide.line.type === "add"
                                ? "+"
                                : " "
                              : ""}
                          </td>
                          <td className={`diff-code ${rightClass}`}>
                            {rightSide
                              ? () =>
                                  renderSpans(
                                    resolveLineSpans(
                                      rightHlSpans!.get(),
                                      rightSide.line
                                    ),
                                    rightSide.line.type,
                                    rightMatches!.get(),
                                    rightActiveMatch!.get(),
                                    initSplitRow.kind !== "context"
                                  )
                              : "\u200b"}
                          </td>
                        </tr>
                      );
                    }}
                  </For>
                  {() => {
                    const pb = paddingBottom.get();
                    if (pb <= 0) return null;
                    return (
                      <tr className="diff-spacer-row" aria-hidden="true">
                        <td colspan={6} style={{ height: `${pb}px` }} />
                      </tr>
                    );
                  }}
                </tbody>
              </table>
            </div>
          );
        }}
      </div>
    </div>
  );
}
