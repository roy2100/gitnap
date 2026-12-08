import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  BarChart3,
  Check,
  ChevronDown,
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
  UploadCloud,
} from "lucide-react";
import type {
  BranchInfo,
  BranchList,
  RepoInfo,
} from "../../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../../bindings/gitnap/internal/store/models";

export type SyncAction = "fetch" | "pull" | "push" | null;

interface TopBarProps {
  repos: RepoEntry[];
  activeRepoPath: string;
  repoInfo: RepoInfo | null;
  branchList: BranchList | null;
  isRefreshing: boolean;
  syncAction: SyncAction;
  lastRefreshedAt: Date | null;
  sidebarWidth: number;
  activityOpen: boolean;
  onToggleActivity: () => void;
  onSelectRepo: (path: string) => void;
  onRemoveRepo: (path: string) => void;
  onOpenAddRepo: () => void;
  onRefresh: () => void;
  onSwitchBranch: (branch: string) => void;
  onRequestDeleteBranch: (branch: BranchInfo) => void;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
}

function BranchRow({
  branch,
  onPick,
  onRequestDelete,
}: {
  branch: BranchInfo;
  onPick: () => void;
  onRequestDelete: () => void;
}) {
  return (
    <div
      className="repo-popover-item"
      onClick={onPick}
      title={branch.isCurrent ? `${branch.name} (current)` : branch.name}
    >
      <Check
        size={14}
        style={{
          visibility: branch.isCurrent ? "visible" : "hidden",
          color: "var(--accent)",
          flexShrink: 0,
        }}
      />
      <div className="repo-popover-info">
        <span className="repo-popover-name">{branch.name}</span>
      </div>
      {branch.lastActive && (
        <span className="branch-last-active" title={branch.lastActive}>
          {branch.lastActive}
        </span>
      )}
      {!branch.isCurrent && (
        <button
          type="button"
          className="repo-remove-btn"
          title={`Delete branch ${branch.name}`}
          aria-label={`Delete branch ${branch.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onRequestDelete();
          }}
        >
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );
}

export function TopBar({
  repos,
  activeRepoPath,
  repoInfo,
  branchList,
  isRefreshing,
  syncAction,
  lastRefreshedAt,
  sidebarWidth: _sidebarWidth,
  activityOpen,
  onToggleActivity,
  onSelectRepo,
  onRemoveRepo,
  onOpenAddRepo,
  onRefresh,
  onSwitchBranch,
  onRequestDeleteBranch,
  onFetch,
  onPull,
  onPush,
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

  const sync = repoInfo?.sync;
  const hasRemote = Boolean(sync && (sync.remote || sync.hasUpstream));
  const remoteName = sync?.remote || "origin";

  let syncTitle = `Fetch ${remoteName}`;
  let syncSub = sync?.upstream || remoteName;
  let syncTooltip = `Fetch updates from ${remoteName}`;
  let SyncIcon = ArrowDownUp;
  let syncHandler = onFetch;
  let showMiniFetch = false;

  if (sync && repoInfo) {
    if (!sync.hasUpstream && !repoInfo.isDetached && repoInfo.hasCommits) {
      syncTitle = "Publish branch";
      syncSub = `to ${remoteName}`;
      syncTooltip = `Publish ${repoInfo.branch} to ${remoteName}`;
      SyncIcon = UploadCloud;
      syncHandler = onPush;
      showMiniFetch = Boolean(sync.remote);
    } else if (sync.behind > 0) {
      syncTitle = `Pull ${remoteName}`;
      syncSub = sync.upstream || remoteName;
      syncTooltip = `Pull ${sync.behind} incoming commit${sync.behind === 1 ? "" : "s"} from ${syncSub}`;
      SyncIcon = ArrowDown;
      syncHandler = onPull;
      showMiniFetch = true;
    } else if (sync.ahead > 0) {
      syncTitle = `Push ${remoteName}`;
      syncSub = sync.upstream || remoteName;
      syncTooltip = `Push ${sync.ahead} local commit${sync.ahead === 1 ? "" : "s"} to ${syncSub}`;
      SyncIcon = ArrowUp;
      syncHandler = onPush;
      showMiniFetch = true;
    }
  }

  return (
    <header className="topbar-shell">
      <div className="topbar">
        <div className="topbar-traffic-guard" aria-hidden="true" />
        <div className="topbar-item" ref={containerRef}>
          <button
            type="button"
            className="topbar-pill topbar-pill-repo"
            onClick={() => setMenuOpen((prev) => !prev)}
            title={activeRepoPath || "Select or add a local repository"}
          >
            <FolderGit2 size={15} className="topbar-icon" />
            <span className="topbar-value">{repoDisplayName}</span>
            <ChevronDown size={13} className="topbar-chevron" />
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
            className="topbar-pill topbar-pill-branch"
            title={branchDisplay}
            disabled={!activeRepoPath}
            onClick={() => setBranchOpen((prev) => !prev)}
          >
            <GitBranch size={14} className="topbar-icon" />
            <span className="topbar-value">{branchDisplay}</span>
            <ChevronDown size={13} className="topbar-chevron" />
          </button>

          {branchOpen && (
            <div
              className="repo-popover branch-popover"
              role="dialog"
              aria-label="Branches"
            >
              <div className="repo-popover-search">
                <input
                  ref={branchSearchInputRef}
                  type="text"
                  className="text-input"
                  placeholder="Filter branches..."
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
                          branch={defaultBranchEntry}
                          onPick={() => {
                            setBranchOpen(false);
                            onSwitchBranch(defaultBranchEntry.name);
                          }}
                          onRequestDelete={() => {
                            setBranchOpen(false);
                            onRequestDeleteBranch(defaultBranchEntry);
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
                            branch={b}
                            onPick={() => {
                              setBranchOpen(false);
                              onSwitchBranch(b.name);
                            }}
                            onRequestDelete={() => {
                              setBranchOpen(false);
                              onRequestDeleteBranch(b);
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

        <div className="topbar-spacer" />

        <div className="topbar-item">
          <button
            type="button"
            className={`topbar-pill topbar-pill-activity${activityOpen ? " active" : ""}`}
            onClick={onToggleActivity}
            disabled={repos.length === 0}
            aria-pressed={activityOpen}
            title={
              activityOpen
                ? "Return to repository workspace"
                : "View contribution activity across local repositories"
            }
          >
            <BarChart3 size={14} className="topbar-icon" />
            <span className="topbar-value">Activity</span>
          </button>
        </div>

        <div className="topbar-divider" aria-hidden="true" />

        {activeRepoPath && hasRemote && (
          <div className="topbar-item">
            <div className="topbar-sync-group">
              <button
                type="button"
                className="topbar-sync-btn"
                onClick={syncHandler}
                disabled={syncAction !== null}
                title={`${syncTooltip} (${syncSub})`}
              >
                <SyncIcon
                  size={14}
                  className={`topbar-icon${syncAction !== null && !showMiniFetch ? " spin" : ""}`}
                />
                <span className="topbar-value">
                  {syncAction === "pull"
                    ? "Pulling..."
                    : syncAction === "push"
                      ? "Pushing..."
                      : syncAction === "fetch" && !showMiniFetch
                        ? "Fetching..."
                        : syncTitle}
                </span>
                {sync && (sync.ahead > 0 || sync.behind > 0) && (
                  <span className="topbar-sync-badges">
                    {sync.ahead > 0 && (
                      <span className="sync-badge sync-badge-ahead">
                        ↑ {sync.ahead}
                      </span>
                    )}
                    {sync.behind > 0 && (
                      <span className="sync-badge sync-badge-behind">
                        ↓ {sync.behind}
                      </span>
                    )}
                  </span>
                )}
              </button>

              {showMiniFetch && (
                <button
                  type="button"
                  className="topbar-btn-fetch-mini"
                  onClick={onFetch}
                  disabled={syncAction !== null}
                  title={`Fetch ${remoteName}`}
                  aria-label={`Fetch ${remoteName}`}
                >
                  <ArrowDownUp
                    size={13}
                    className={syncAction === "fetch" ? "spin" : undefined}
                  />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="topbar-item">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={onRefresh}
            disabled={(!activeRepoPath && !activityOpen) || isRefreshing}
            title={`Refresh repository status and history (${refreshSubtitle})`}
            aria-label="Refresh repository"
          >
            <RefreshCw
              size={15}
              className={isRefreshing ? "spin" : undefined}
            />
          </button>
        </div>
      </div>
    </header>
  );
}
