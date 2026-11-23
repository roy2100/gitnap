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
import type { RepoInfo } from "../../bindings/mygit/internal/git/models";
import type { RepoEntry } from "../../bindings/mygit/internal/store/models";

interface TopBarProps {
  repos: RepoEntry[];
  activeRepoPath: string;
  repoInfo: RepoInfo | null;
  isRefreshing: boolean;
  lastRefreshedAt: Date | null;
  sidebarWidth: number;
  onSelectRepo: (path: string) => void;
  onRemoveRepo: (path: string) => void;
  onOpenAddRepo: () => void;
  onRefresh: () => void;
}

export function TopBar({
  repos,
  activeRepoPath,
  repoInfo,
  isRefreshing,
  lastRefreshedAt,
  sidebarWidth,
  onSelectRepo,
  onRemoveRepo,
  onOpenAddRepo,
  onRefresh,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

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

        <div className="topbar-item">
          <div className="topbar-btn topbar-btn-branch" title={branchDisplay}>
            <GitBranch size={16} className="topbar-icon" />
            <div className="topbar-meta">
              <span className="topbar-label">Current Branch</span>
              <span className="topbar-value">{branchDisplay}</span>
            </div>
          </div>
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
