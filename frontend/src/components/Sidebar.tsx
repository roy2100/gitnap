import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Search,
  X,
} from "lucide-react";
import type {
  ChangedFile,
  CommitSummary,
} from "../../bindings/gitnap/internal/git/models";
import { StatusBadge, splitPath } from "./StatusBadge";

export type SidebarTab = "changes" | "history";

interface SidebarProps {
  width: number;
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  changes: ChangedFile[];
  changesFilter: string;
  onChangesFilterChange: (q: string) => void;
  selectedChangeKey: string;
  onSelectChange: (file: ChangedFile) => void;
  uncheckedKeys: Set<string>;
  onToggleFileCheck: (key: string) => void;
  onToggleAllCheck: () => void;
  commitSummary: string;
  onCommitSummaryChange: (v: string) => void;
  commitDescription: string;
  onCommitDescriptionChange: (v: string) => void;
  onCommit: () => Promise<void> | void;
  isCommitting: boolean;
  currentBranch: string;
  isDetached: boolean;
  commits: CommitSummary[];
  incomingCommits: CommitSummary[];
  upstreamName: string;
  aheadCount: number;
  commitFilter: string;
  onCommitFilterChange: (q: string) => void;
  selectedCommitHash: string;
  onSelectCommit: (hash: string) => void;
  hasMoreCommits: boolean;
  loadingMoreCommits: boolean;
  onLoadMoreCommits: () => void;
  hasCommits: boolean;
  historyListRef: React.RefObject<HTMLDivElement>;
  onFocusCommitFiles: () => void;
}

export function changeFileKey(file: ChangedFile): string {
  return `${file.status}:${file.oldPath ?? ""}:${file.path}`;
}

export function Sidebar({
  width,
  activeTab,
  onTabChange,
  changes,
  changesFilter,
  onChangesFilterChange,
  selectedChangeKey,
  onSelectChange,
  uncheckedKeys,
  onToggleFileCheck,
  onToggleAllCheck,
  commitSummary,
  onCommitSummaryChange,
  commitDescription,
  onCommitDescriptionChange,
  onCommit,
  isCommitting,
  currentBranch,
  isDetached,
  commits,
  incomingCommits,
  upstreamName,
  aheadCount,
  commitFilter,
  onCommitFilterChange,
  selectedCommitHash,
  onSelectCommit,
  hasMoreCommits,
  loadingMoreCommits,
  onLoadMoreCommits,
  hasCommits,
  historyListRef,
  onFocusCommitFiles,
}: SidebarProps) {
  const changesListRef = useRef<HTMLDivElement>(null);
  const masterCheckboxRef = useRef<HTMLInputElement>(null);
  const [incomingExpanded, setIncomingExpanded] = useState(true);

  const filteredChanges = useMemo(() => {
    const q = changesFilter.trim().toLowerCase();
    if (!q) return changes;
    return changes.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(q))
    );
  }, [changes, changesFilter]);

  const selectedCount = useMemo(() => {
    let count = 0;
    for (const f of changes) {
      if (!uncheckedKeys.has(changeFileKey(f))) {
        count++;
      }
    }
    return count;
  }, [changes, uncheckedKeys]);

  const allChecked = changes.length > 0 && selectedCount === changes.length;
  const someChecked = selectedCount > 0 && selectedCount < changes.length;

  useEffect(() => {
    if (masterCheckboxRef.current) {
      masterCheckboxRef.current.indeterminate = someChecked;
    }
  }, [someChecked]);

  const canCommit =
    selectedCount > 0 && commitSummary.trim().length > 0 && !isCommitting;

  const commitButtonLabel =
    currentBranch && !isDetached && currentBranch !== "HEAD (unborn)"
      ? `Commit to ${currentBranch}`
      : "Commit";

  const rowVirtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => historyListRef.current,
    estimateSize: () => 56,
    overscan: 10,
  });

  useEffect(() => {
    const target =
      activeTab === "changes" ? changesListRef.current : historyListRef.current;
    target?.focus({ preventScroll: true });
  }, [activeTab, historyListRef]);

  // Ensure the selected commit is scrolled into view when switching to History
  // or jumping directly to a commit from the Contributions / Activity view.
  useEffect(() => {
    if (activeTab !== "history" || !selectedCommitHash) return;
    const idx = commits.findIndex((c) => c.hash === selectedCommitHash);
    if (idx < 0) return;

    const raf = requestAnimationFrame(() => {
      const el = historyListRef.current;
      if (!el) return;
      const viewTop = el.scrollTop;
      const viewBottom = viewTop + el.clientHeight;
      const item = rowVirtualizer
        .getVirtualItems()
        .find((v) => v.index === idx);
      const isVisible =
        item !== undefined && item.start >= viewTop && item.end <= viewBottom;
      if (!isVisible) {
        rowVirtualizer.scrollToIndex(idx, { align: "center" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTab, selectedCommitHash, commits, historyListRef, rowVirtualizer]);

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    if (activeTab !== "history" || !hasMoreCommits || loadingMoreCommits) {
      return;
    }
    const last = virtualItems[virtualItems.length - 1];
    if (last && last.index >= commits.length - 8) {
      onLoadMoreCommits();
    }
  }, [
    activeTab,
    virtualItems,
    commits.length,
    hasMoreCommits,
    loadingMoreCommits,
    onLoadMoreCommits,
  ]);

  const handleChangesKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (filteredChanges.length === 0) return;
    const currentIdx = filteredChanges.findIndex(
      (f) => changeFileKey(f) === selectedChangeKey
    );
    let nextIdx: number;
    switch (e.key) {
      case "ArrowDown":
        nextIdx =
          currentIdx < 0
            ? 0
            : Math.min(filteredChanges.length - 1, currentIdx + 1);
        break;
      case "ArrowUp":
        nextIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1);
        break;
      case "Home":
        nextIdx = 0;
        break;
      case "End":
        nextIdx = filteredChanges.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (nextIdx !== currentIdx) {
      onSelectChange(filteredChanges[nextIdx]);
    }
    (
      changesListRef.current?.children[nextIdx] as HTMLElement | undefined
    )?.scrollIntoView({ block: "nearest" });
  };

  const handleHistoryKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (commits.length === 0) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      onFocusCommitFiles();
      return;
    }
    const currentIdx = commits.findIndex((c) => c.hash === selectedCommitHash);
    let nextIdx: number;
    switch (e.key) {
      case "ArrowDown":
        nextIdx =
          currentIdx < 0 ? 0 : Math.min(commits.length - 1, currentIdx + 1);
        break;
      case "ArrowUp":
        nextIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1);
        break;
      case "Home":
        nextIdx = 0;
        break;
      case "End":
        nextIdx = commits.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (nextIdx !== currentIdx) {
      onSelectCommit(commits[nextIdx].hash);
    }
    rowVirtualizer.scrollToIndex(nextIdx, { align: "auto" });
  };

  const handleCommitInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canCommit) {
      e.preventDefault();
      onCommit();
    }
  };

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "changes"}
          className={`sidebar-tab${activeTab === "changes" ? " active" : ""}`}
          onClick={() => onTabChange("changes")}
        >
          <span>Changes</span>
          {changes.length > 0 && (
            <span className="tab-badge">{changes.length}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "history"}
          className={`sidebar-tab${activeTab === "history" ? " active" : ""}`}
          onClick={() => onTabChange("history")}
        >
          <span>History</span>
          {incomingCommits.length > 0 && (
            <span
              className="tab-badge tab-badge-incoming"
              title={`${incomingCommits.length} incoming commit${incomingCommits.length === 1 ? "" : "s"}`}
            >
              ↓{incomingCommits.length}
            </span>
          )}
          {aheadCount > 0 && (
            <span
              className="tab-badge tab-badge-ahead"
              title={`${aheadCount} unpushed commit${aheadCount === 1 ? "" : "s"}`}
            >
              ↑{aheadCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === "changes" ? (
        <>
          <div className="filter-box">
            <div className="filter-input-wrap">
              <Search size={13} className="filter-icon" />
              <input
                type="text"
                className="text-input with-icon"
                placeholder="Filter changed files..."
                value={changesFilter}
                onChange={(e) => onChangesFilterChange(e.target.value)}
              />
              {changesFilter && (
                <button
                  type="button"
                  className="filter-clear"
                  aria-label="Clear filter"
                  onClick={() => onChangesFilterChange("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {changes.length > 0 && (
            <label className="changes-select-bar">
              <span className="changes-select-left">
                <input
                  ref={masterCheckboxRef}
                  type="checkbox"
                  className="file-checkbox"
                  checked={allChecked}
                  onChange={onToggleAllCheck}
                />
                <span>Select all</span>
              </span>
              <span className="changes-select-count">
                {selectedCount} / {changes.length} files
              </span>
            </label>
          )}

          <div
            key="changes-list"
            ref={changesListRef}
            className="sidebar-list"
            role="listbox"
            tabIndex={0}
            onKeyDown={handleChangesKeyDown}
          >
            {filteredChanges.length === 0 ? (
              <div className="sidebar-empty">
                {changes.length === 0
                  ? "No local changes"
                  : "No files match your filter"}
              </div>
            ) : (
              filteredChanges.map((file) => {
                const key = changeFileKey(file);
                const selected = key === selectedChangeKey;
                const checked = !uncheckedKeys.has(key);
                const { dir, base } = splitPath(file.path);
                const title =
                  file.oldPath && file.oldPath !== file.path
                    ? `${file.oldPath} → ${file.path}`
                    : file.path;

                return (
                  <div
                    key={key}
                    role="option"
                    aria-selected={selected}
                    className={`file-row file-row-selectable${selected ? " selected" : ""}`}
                    title={title}
                    onClick={() => {
                      changesListRef.current?.focus({ preventScroll: true });
                      onSelectChange(file);
                    }}
                  >
                    <input
                      type="checkbox"
                      className="file-checkbox"
                      checked={checked}
                      aria-label={`Include ${file.path} in commit`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => onToggleFileCheck(key)}
                    />
                    <div className="file-path-stack">
                      <span className="file-basename">{base}</span>
                      <span className="file-dir">{dir ? dir.replace(/\/$/, "") : "/"}</span>
                    </div>
                    {file.staged && (
                      <span
                        className="staged-dot"
                        title="Includes staged changes"
                        aria-label="Staged"
                      />
                    )}
                    <StatusBadge status={file.status} />
                  </div>
                );
              })
            )}
          </div>

          <div className="commit-box-wrap">
            <form
              className="commit-box"
              onSubmit={(e) => {
                e.preventDefault();
                if (canCommit) onCommit();
              }}
            >
              <div className="commit-box-header">
                <span className="commit-box-title">Commit</span>
                <span className="commit-box-count">
                  {selectedCount} {selectedCount === 1 ? "file" : "files"}
                </span>
              </div>
              <input
                type="text"
                className="text-input commit-summary-input"
                placeholder="Summary (required)"
                value={commitSummary}
                disabled={isCommitting}
                onChange={(e) => onCommitSummaryChange(e.target.value)}
                onKeyDown={handleCommitInputKeyDown}
              />
              <textarea
                className="commit-desc-input"
                rows={3}
                placeholder="Add an optional extended description..."
                value={commitDescription}
                disabled={isCommitting}
                onChange={(e) => onCommitDescriptionChange(e.target.value)}
                onKeyDown={handleCommitInputKeyDown}
              />
              <button
                type="submit"
                className="btn btn-primary commit-submit-btn"
                disabled={!canCommit}
                title="Commit selected changes (Cmd+Enter)"
              >
                {isCommitting ? "Committing..." : commitButtonLabel}
              </button>
            </form>
          </div>
        </>
      ) : (
        <>
          <div className="filter-box">
            <div className="filter-input-wrap">
              <Search size={13} className="filter-icon" />
              <input
                type="text"
                className="text-input with-icon"
                placeholder="Filter commits..."
                value={commitFilter}
                onChange={(e) => onCommitFilterChange(e.target.value)}
              />
              {commitFilter && (
                <button
                  type="button"
                  className="filter-clear"
                  aria-label="Clear filter"
                  onClick={() => onCommitFilterChange("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {incomingCommits.length > 0 && (
            <div className="incoming-section">
              <button
                type="button"
                className="incoming-header"
                onClick={() => setIncomingExpanded((prev) => !prev)}
                aria-expanded={incomingExpanded}
              >
                {incomingExpanded ? (
                  <ChevronDown size={13} />
                ) : (
                  <ChevronRight size={13} />
                )}
                <ArrowDown size={12} className="incoming-header-icon" />
                <span className="incoming-header-title">
                  Incoming{upstreamName ? ` (${upstreamName})` : ""}
                </span>
                <span className="tab-badge tab-badge-incoming">
                  {incomingCommits.length}
                </span>
              </button>

              {incomingExpanded && (
                <div className="incoming-list" role="listbox" aria-label="Incoming commits">
                  {incomingCommits.map((commit) => {
                    const selected = commit.hash === selectedCommitHash;
                    return (
                      <div
                        key={commit.hash}
                        role="option"
                        aria-selected={selected}
                        className={`incoming-row${selected ? " selected" : ""}`}
                        onClick={() => onSelectCommit(commit.hash)}
                      >
                        <div className="commit-row-top">
                          <span className="commit-subject" title={commit.subject}>
                            {commit.subject || "(no commit message)"}
                          </span>
                          <ArrowDown
                            size={12}
                            className="commit-sync-icon commit-incoming-icon"
                            aria-label="Incoming from remote"
                          />
                        </div>
                        <div className="commit-meta">
                          {commit.author} · {commit.relativeDate}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div
            key="history-list"
            ref={historyListRef}
            className="sidebar-list"
            role="listbox"
            tabIndex={0}
            onKeyDown={handleHistoryKeyDown}
          >
            {commits.length === 0 ? (
              <div className="sidebar-empty">
                {!hasCommits
                  ? "This repository has no commits yet"
                  : commitFilter
                    ? "No matching commits"
                    : "No commits found"}
              </div>
            ) : (
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {virtualItems.map((virtualRow) => {
                  const commit = commits[virtualRow.index];
                  const selected = commit.hash === selectedCommitHash;
                  return (
                    <div
                      key={commit.hash}
                      role="option"
                      aria-selected={selected}
                      className={`commit-row${selected ? " selected" : ""}`}
                      style={{
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      onClick={() => {
                        historyListRef.current?.focus({ preventScroll: true });
                        onSelectCommit(commit.hash);
                      }}
                    >
                      <div className="commit-row-top">
                        <span className="commit-subject" title={commit.subject}>
                          {commit.subject || "(no commit message)"}
                        </span>
                        {commit.unpushed && (
                          <span
                            className="commit-sync-icon commit-unpushed-icon"
                            title="Not pushed to remote"
                            aria-label="Unpushed"
                          >
                            <ArrowUp size={12} />
                          </span>
                        )}
                      </div>
                      <div className="commit-meta">
                        {commit.author} · {commit.relativeDate}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
