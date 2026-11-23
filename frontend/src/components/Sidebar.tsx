import { useEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, X } from "lucide-react";
import type {
  ChangedFile,
  CommitSummary,
} from "../../bindings/mygit/internal/git/models";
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
  commits: CommitSummary[];
  commitFilter: string;
  onCommitFilterChange: (q: string) => void;
  selectedCommitHash: string;
  onSelectCommit: (hash: string) => void;
  hasMoreCommits: boolean;
  loadingMoreCommits: boolean;
  onLoadMoreCommits: () => void;
  hasCommits: boolean;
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
  commits,
  commitFilter,
  onCommitFilterChange,
  selectedCommitHash,
  onSelectCommit,
  hasMoreCommits,
  loadingMoreCommits,
  onLoadMoreCommits,
  hasCommits,
}: SidebarProps) {
  const historyScrollRef = useRef<HTMLDivElement>(null);

  const filteredChanges = useMemo(() => {
    const q = changesFilter.trim().toLowerCase();
    if (!q) return changes;
    return changes.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(q))
    );
  }, [changes, changesFilter]);

  const rowVirtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => historyScrollRef.current,
    estimateSize: () => 52,
    overscan: 10,
  });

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
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const currentIdx = filteredChanges.findIndex(
      (f) => changeFileKey(f) === selectedChangeKey
    );
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIdx =
      currentIdx < 0
        ? 0
        : Math.max(0, Math.min(filteredChanges.length - 1, currentIdx + delta));
    onSelectChange(filteredChanges[nextIdx]);
  };

  const handleHistoryKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (commits.length === 0) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const currentIdx = commits.findIndex((c) => c.hash === selectedCommitHash);
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIdx =
      currentIdx < 0
        ? 0
        : Math.max(0, Math.min(commits.length - 1, currentIdx + delta));
    onSelectCommit(commits[nextIdx].hash);
    rowVirtualizer.scrollToIndex(nextIdx, { align: "auto" });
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

          <div
            className="sidebar-list"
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
                const { dir, base } = splitPath(file.path);
                const title =
                  file.oldPath && file.oldPath !== file.path
                    ? `${file.oldPath} → ${file.path}`
                    : file.path;

                return (
                  <div
                    key={key}
                    className={`file-row file-row-selectable${selected ? " selected" : ""}`}
                    title={title}
                    onClick={() => onSelectChange(file)}
                  >
                    <div className="file-path-full">
                      {dir && <span className="file-dir">{dir}</span>}
                      <span className="file-basename">{base}</span>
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

          <div
            ref={historyScrollRef}
            className="sidebar-list"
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
                      className={`commit-row${selected ? " selected" : ""}`}
                      style={{
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      onClick={() => onSelectCommit(commit.hash)}
                    >
                      <div className="commit-subject" title={commit.subject}>
                        {commit.subject || "(no commit message)"}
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
