import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type {
  BranchList,
  RepoInfo,
} from "../../bindings/mygit/internal/git/models";
import type { RepoEntry } from "../../bindings/mygit/internal/store/models";

interface TopBarProps {
  repos: RepoEntry[];
  activeRepoPath: string;
  repoInfo: RepoInfo | null;
  branchList: BranchList | null;
  isRefreshing: boolean;
  lastRefreshedAt: Date | null;
  sidebarWidth: number;
  onSelectRepo: (path: string) => void;
  onRemoveRepo: (path: string) => void;
  onOpenAddRepo: () => void;
  onRefresh: () => void;
  onSwitchBranch: (branch: string) => void;
}

function BranchRow({
  name,
  isCurrent,
  onPick,
}: {
  name: string;
  isCurrent: boolean;
  onPick: () => void;
}) {
  return (
    <div
      className="repo-popover-item"
      onClick={onPick}
      title={isCurrent ? `${name} (current)` : name}
    >
      <Check
        size={14}
        style={{
          visibility: isCurrent ? "visible" : "hidden",
          color: "var(--accent)",
          flexShrink: 0,
        }}
      />
      <div className="repo-popover-info">
        <span className="repo-popover-name">{name}</span>
      </div>
    </div>
  );
}

export function TopBar({
  repos,
  activeRepoPath,
  repoInfo,
  branchList,
  isRefreshing,
  lastRefreshedAt,
  sidebarWidth,
  onSelectRepo,
  onRemoveRepo,
  onOpenAddRepo,
  onRefresh,
  onSwitchBranch,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [branchOpen, setBranchOpen] = useState(false);
  const [branchFilter, setBranchFilter] = useState("");
  const branchContainerRef = useRef<HTMLDivElement>(null);
  const branchSearchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menuOpen) {
      setFilter("");
      return;
    }
    searchInputRef.current?.focus();

    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const filteredRepos = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)
    );
  }, [repos, filter]);

  useEffect(() => {
    if (!branchOpen) {
      setBranchFilter("");
      return;
    }
    branchSearchInputRef.current?.focus();

    const handleMouseDown = (e: MouseEvent) => {
      if (
        branchContainerRef.current &&
        !branchContainerRef.current.contains(e.target as Node)
      ) {
        setBranchOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBranchOpen(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [branchOpen]);

  const allBranches = useMemo(
    () => branchList?.branches ?? [],
    [branchList]
  );
  const filteredBranches = useMemo(() => {
    const q = branchFilter.trim().toLowerCase();
    if (!q) return allBranches;
    return allBranches.filter((b) => b.name.toLowerCase().includes(q));
  }, [allBranches, branchFilter]);
  const defaultBranchName = branchList?.defaultBranch || "";
  const defaultBranchEntry = filteredBranches.find(
    (b) => b.name === defaultBranchName
  );
  const otherBranches = filteredBranches.filter(
    (b) => b.name !== defaultBranchName
  );

  const activeEntry = repos.find((r) => r.path === activeRepoPath);
  const repoDisplayName =
    repoInfo?.name || activeEntry?.name || "No Repository Selected";
  const branchDisplay = repoInfo?.branch || (activeRepoPath ? "Loading..." : "—");

  const refreshSubtitle = lastRefreshedAt
    ? `Updated ${lastRefreshedAt.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })}`
    : "Cmd+R";

  return (
    <header className="topbar-shell">
      <div className="titlebar-strip" aria-hidden="true" />
      <div className="topbar">
        <div
          className="topbar-item topbar-item-repo"
          ref={containerRef}
          style={{ width: sidebarWidth + 1 }}
        >
          <button
            type="button"
            className="topbar-btn topbar-btn-repo"
            onClick={() => setMenuOpen((prev) => !prev)}
            title={activeRepoPath || "Select or add a local repository"}
          >
            <FolderGit2 size={16} className="topbar-icon" />
            <div className="topbar-meta">
              <span className="topbar-label">Current Repository</span>
              <span className="topbar-value">{repoDisplayName}</span>
            </div>
            <ChevronDown size={14} className="topbar-chevron" />
          </button>

          {menuOpen && (
            <div className="repo-popover" role="dialog" aria-label="Repositories">
              <div className="repo-popover-search">
                <input
                  ref={searchInputRef}
                  type="text"
                  className="text-input"
                  placeholder="Filter repositories..."
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>

              <div className="repo-popover-list">
                {filteredRepos.length === 0 ? (
                  <div className="sidebar-empty" style={{ padding: "16px 12px" }}>
                    {repos.length === 0
                      ? "No repositories added yet"
                      : "No matching repositories"}
                  </div>
                ) : (
                  filteredRepos.map((repo) => {
                    const isActive = repo.path === activeRepoPath;
                    return (
                      <div
                        key={repo.path}
                        className={`repo-popover-item${isActive ? " active" : ""}`}
                        onClick={() => {
                          setMenuOpen(false);
                          onSelectRepo(repo.path);
                        }}
                      >
                        <Check
                          size={14}
                          style={{
                            visibility: isActive ? "visible" : "hidden",
                            color: "var(--accent)",
                            flexShrink: 0,
                          }}
                        />
                        <div className="repo-popover-info">
                          <span className="repo-popover-name">{repo.name}</span>
                          <span className="repo-popover-path" title={repo.path}>
                            {repo.path}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="repo-remove-btn"
                          title="Remove from list"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveRepo(repo.path);
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="repo-popover-footer">
                <button
                  type="button"
                  className="repo-add-action"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenAddRepo();
                  }}
                >
                  <Plus size={14} />
                  Add Local Repository...
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="topbar-item" ref={branchContainerRef}>
          <button
            type="button"
            className="topbar-btn topbar-btn-branch"
            title={branchDisplay}
            disabled={!activeRepoPath}
            onClick={() => setBranchOpen((prev) => !prev)}
          >
            <GitBranch size={16} className="topbar-icon" />
            <div className="topbar-meta">
              <span className="topbar-label">Current Branch</span>
              <span className="topbar-value">{branchDisplay}</span>
            </div>
            <ChevronDown size={14} className="topbar-chevron" />
          </button>

          {branchOpen && (
            <div className="repo-popover" role="dialog" aria-label="Branches">
              <div className="repo-popover-search">
                <input
                  ref={branchSearchInputRef}
                  type="text"
                  className="text-input"
                  placeholder="Filter"
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(e.target.value)}
                />
              </div>

              <div className="repo-popover-list">
                {filteredBranches.length === 0 ? (
                  <div className="sidebar-empty" style={{ padding: "16px 12px" }}>
                    {allBranches.length === 0
                      ? "No branches yet"
                      : "No matching branches"}
                  </div>
                ) : (
                  <>
                    {defaultBranchEntry && (
                      <>
                        <div className="popover-section-label">
                          Default Branch
                        </div>
                        <BranchRow
                          name={defaultBranchEntry.name}
                          isCurrent={defaultBranchEntry.isCurrent}
                          onPick={() => {
                            setBranchOpen(false);
                            onSwitchBranch(defaultBranchEntry.name);
                          }}
                        />
                      </>
                    )}
                    {otherBranches.length > 0 && (
                      <>
                        <div className="popover-section-label">
                          Other Branches
                        </div>
                        {otherBranches.map((b) => (
                          <BranchRow
                            key={b.name}
                            name={b.name}
                            isCurrent={b.isCurrent}
                            onPick={() => {
                              setBranchOpen(false);
                              onSwitchBranch(b.name);
                            }}
                          />
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="topbar-item">
          <button
            type="button"
            className="topbar-btn topbar-btn-refresh"
            onClick={onRefresh}
            disabled={!activeRepoPath || isRefreshing}
            title="Refresh repository status and history (Cmd+R)"
          >
            <RefreshCw
              size={15}
              className={`topbar-icon${isRefreshing ? " spin" : ""}`}
            />
            <div className="topbar-meta">
              <span className="topbar-value" style={{ fontSize: "12px" }}>
                Refresh
              </span>
              <span className="topbar-label">{refreshSubtitle}</span>
            </div>
          </button>
        </div>

        <div className="topbar-spacer" />
      </div>
    </header>
  );
}
