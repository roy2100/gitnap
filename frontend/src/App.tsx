import { useCallback, useEffect, useRef, useState } from "react";
import { FolderGit2, Plus } from "lucide-react";
import { GitService } from "../bindings/mygit";
import type {
  BranchList,
  ChangedFile,
  CommitDetail,
  CommitFile,
  CommitSummary,
  DiffResult,
  RepoInfo,
} from "../bindings/mygit/internal/git/models";
import type { RepoEntry } from "../bindings/mygit/internal/store/models";
import { AddRepoModal } from "./components/AddRepoModal";
import { CommitDetailPane, commitFileKey } from "./components/CommitDetailPane";
import { DiffView, type DiffViewMode } from "./components/DiffView";
import { Sidebar, changeFileKey, type SidebarTab } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";

const COMMIT_PAGE_SIZE = 100;
const DEFAULT_SIDEBAR_WIDTH = 280;
const DEFAULT_FILES_PANE_WIDTH = 260;

function readSavedWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.max(min, Math.min(max, n));
    }
  } catch {
    // Ignore storage errors.
  }
  return fallback;
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function App() {
  const [repos, setRepos] = useState<RepoEntry[]>([]);
  const [activeRepoPath, setActiveRepoPath] = useState("");
  const [repoInfo, setRepoInfo] = useState<RepoInfo | null>(null);
  const [branchList, setBranchList] = useState<BranchList | null>(null);
  const [appError, setAppError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);

  const [activeTab, setActiveTab] = useState<SidebarTab>("changes");

  // Changes state
  const [changes, setChanges] = useState<ChangedFile[]>([]);
  const [changesFilter, setChangesFilter] = useState("");
  const [selectedChange, setSelectedChange] = useState<ChangedFile | null>(null);

  // History state
  const [commits, setCommits] = useState<CommitSummary[]>([]);
  const [commitFilter, setCommitFilter] = useState("");
  const [debouncedCommitFilter, setDebouncedCommitFilter] = useState("");
  const [hasMoreCommits, setHasMoreCommits] = useState(false);
  const [loadingMoreCommits, setLoadingMoreCommits] = useState(false);
  const [selectedCommitHash, setSelectedCommitHash] = useState("");
  const [commitDetail, setCommitDetail] = useState<CommitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [selectedCommitFile, setSelectedCommitFile] = useState<CommitFile | null>(null);

  // Diff viewer state & preferences
  const [viewMode, setViewMode] = useState<DiffViewMode>("unified");
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [forceLoadDiff, setForceLoadDiff] = useState(false);
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");

  // Resizable pane widths
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    readSavedWidth("mygit.sidebarWidth", DEFAULT_SIDEBAR_WIDTH, 200, 480)
  );
  const [filesPaneWidth, setFilesPaneWidth] = useState(() =>
    readSavedWidth("mygit.filesPaneWidth", DEFAULT_FILES_PANE_WIDTH, 180, 520)
  );

  useEffect(() => {
    try {
      localStorage.setItem("mygit.sidebarWidth", String(sidebarWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem("mygit.filesPaneWidth", String(filesPaneWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [filesPaneWidth]);

  const startResize = useCallback(
    (
      e: React.MouseEvent,
      initialWidth: number,
      min: number,
      max: number,
      setter: (w: number) => void
    ) => {
      e.preventDefault();
      const startX = e.clientX;
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMouseMove = (ev: MouseEvent) => {
        const next = Math.max(min, Math.min(max, initialWidth + (ev.clientX - startX)));
        setter(next);
      };

      const onMouseUp = () => {
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    },
    []
  );

  // Monotonic sequence counters to guard against stale async responses.
  const repoSeqRef = useRef(0);
  const commitsSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const diffSeqRef = useRef(0);
  const lastRefreshMsRef = useRef(0);

  const historyListRef = useRef<HTMLDivElement>(null);
  const commitFilesListRef = useRef<HTMLDivElement>(null);

  // Keep latest selections in refs for clean refresh reads without effect loops.
  const selectedChangeRef = useRef<ChangedFile | null>(null);
  selectedChangeRef.current = selectedChange;
  const selectedCommitHashRef = useRef("");
  selectedCommitHashRef.current = selectedCommitHash;
  const selectedCommitFileRef = useRef<CommitFile | null>(null);
  selectedCommitFileRef.current = selectedCommitFile;

  // Debounce commit search input so rapid typing doesn't spam git log.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedCommitFilter(commitFilter);
    }, 200);
    return () => clearTimeout(timer);
  }, [commitFilter]);

  const loadWorkingDiff = useCallback(
    async (
      repoPath: string,
      file: ChangedFile | null,
      hideWs: boolean,
      force: boolean
    ) => {
      const seq = ++diffSeqRef.current;
      if (!repoPath || !file) {
        setDiff(null);
        setDiffError("");
        setDiffLoading(false);
        return;
      }

      setDiffLoading(true);
      setDiffError("");
      try {
        const res = await GitService.GetWorkingFileDiff(
          repoPath,
          file.path,
          file.oldPath ?? "",
          file.status,
          hideWs,
          force
        );
        if (seq !== diffSeqRef.current) return;
        setDiff(res);
      } catch (err) {
        if (seq !== diffSeqRef.current) return;
        setDiff(null);
        setDiffError(formatError(err));
      } finally {
        if (seq === diffSeqRef.current) {
          setDiffLoading(false);
        }
      }
    },
    []
  );

  const loadCommitDiff = useCallback(
    async (
      repoPath: string,
      hash: string,
      file: CommitFile | null,
      hideWs: boolean,
      force: boolean
    ) => {
      const seq = ++diffSeqRef.current;
      if (!repoPath || !hash || !file) {
        setDiff(null);
        setDiffError("");
        setDiffLoading(false);
        return;
      }

      setDiffLoading(true);
      setDiffError("");
      try {
        const res = await GitService.GetCommitFileDiff(
          repoPath,
          hash,
          file.path,
          file.oldPath ?? "",
          hideWs,
          force
        );
        if (seq !== diffSeqRef.current) return;
        setDiff(res);
      } catch (err) {
        if (seq !== diffSeqRef.current) return;
        setDiff(null);
        setDiffError(formatError(err));
      } finally {
        if (seq === diffSeqRef.current) {
          setDiffLoading(false);
        }
      }
    },
    []
  );

  const loadCommitDetail = useCallback(
    async (repoPath: string, hash: string, preferredFileKey?: string) => {
      const seq = ++detailSeqRef.current;
      if (!repoPath || !hash) {
        setCommitDetail(null);
        setSelectedCommitFile(null);
        setDetailError("");
        setDetailLoading(false);
        return;
      }

      setDetailLoading(true);
      setDetailError("");
      try {
        const detail = await GitService.GetCommitDetail(repoPath, hash);
        if (seq !== detailSeqRef.current) return;
        setCommitDetail(detail);
        const files = detail.files ?? [];
        const match =
          (preferredFileKey &&
            files.find((f) => commitFileKey(f) === preferredFileKey)) ||
          files[0] ||
          null;
        setSelectedCommitFile(match);
        setForceLoadDiff(false);
      } catch (err) {
        if (seq !== detailSeqRef.current) return;
        setCommitDetail(null);
        setSelectedCommitFile(null);
        setDetailError(formatError(err));
      } finally {
        if (seq === detailSeqRef.current) {
          setDetailLoading(false);
        }
      }
    },
    []
  );

  const loadCommitsList = useCallback(
    async (repoPath: string, query: string, preserveSelection: boolean) => {
      const seq = ++commitsSeqRef.current;
      if (!repoPath) return "";
      const commitList = await GitService.GetCommits(
        repoPath,
        0,
        COMMIT_PAGE_SIZE,
        query
      );
      if (seq !== commitsSeqRef.current) return "";

      const safeCommits = commitList ?? [];
      setCommits(safeCommits);
      setHasMoreCommits(safeCommits.length === COMMIT_PAGE_SIZE);

      const curHash = selectedCommitHashRef.current;
      const nextHash =
        preserveSelection && curHash && safeCommits.some((c) => c.hash === curHash)
          ? curHash
          : (safeCommits[0]?.hash ?? "");
      setSelectedCommitHash(nextHash);
      return nextHash;
    },
    []
  );

  const loadRepositoryData = useCallback(
    async (repoPath: string, query: string, preserveSelection: boolean) => {
      const seq = ++repoSeqRef.current;
      if (!repoPath) {
        setRepoInfo(null);
        setBranchList(null);
        setChanges([]);
        setSelectedChange(null);
        setCommits([]);
        setSelectedCommitHash("");
        setCommitDetail(null);
        setSelectedCommitFile(null);
        setDiff(null);
        return null;
      }

      setIsRefreshing(true);
      setAppError("");
      try {
        const [info, workingChanges, branches, nextHash] = await Promise.all([
          GitService.GetRepoInfo(repoPath),
          GitService.GetWorkingChanges(repoPath),
          GitService.ListBranches(repoPath),
          loadCommitsList(repoPath, query, preserveSelection),
        ]);
        if (seq !== repoSeqRef.current) return null;

        const safeChanges = workingChanges ?? [];
        setRepoInfo(info);
        setBranchList(branches ?? null);
        setChanges(safeChanges);
        setLastRefreshedAt(new Date());
        lastRefreshMsRef.current = Date.now();

        const curChange = selectedChangeRef.current;
        const nextChange =
          preserveSelection && curChange
            ? (safeChanges.find(
                (f) => changeFileKey(f) === changeFileKey(curChange)
              ) ??
              safeChanges[0] ??
              null)
            : (safeChanges[0] ?? null);
        setSelectedChange(nextChange);

        return { nextChange, nextHash };
      } catch (err) {
        if (seq !== repoSeqRef.current) return null;
        setAppError(formatError(err));
        return null;
      } finally {
        if (seq === repoSeqRef.current) {
          setIsRefreshing(false);
        }
      }
    },
    [loadCommitsList]
  );

  // Initial startup load.
  useEffect(() => {
    GitService.ListRepos()
      .then((cfg) => {
        const repoList = cfg.repos ?? [];
        setRepos(repoList);
        const initialPath =
          cfg.activeRepo || (repoList.length > 0 ? repoList[0].path : "");
        setActiveRepoPath(initialPath);
      })
      .catch((err) => {
        setAppError(formatError(err));
      });
  }, []);

  // Load repository when activeRepoPath changes.
  useEffect(() => {
    if (!activeRepoPath) return;
    loadRepositoryData(activeRepoPath, "", false);
  }, [activeRepoPath, loadRepositoryData]);

  // Reload commit list only when debouncedCommitFilter changes.
  useEffect(() => {
    if (!activeRepoPath) return;
    loadCommitsList(activeRepoPath, debouncedCommitFilter, false).catch((err) => {
      setAppError(formatError(err));
    });
  }, [activeRepoPath, debouncedCommitFilter, loadCommitsList]);

  // Fetch commit detail when selectedCommitHash changes.
  useEffect(() => {
    if (!activeRepoPath || !selectedCommitHash) {
      setCommitDetail(null);
      setSelectedCommitFile(null);
      return;
    }
    loadCommitDetail(activeRepoPath, selectedCommitHash);
  }, [activeRepoPath, selectedCommitHash, loadCommitDetail]);

  // Fetch diff whenever active tab, selected file, whitespace option, or forceLoad changes.
  useEffect(() => {
    if (!activeRepoPath) return;
    if (activeTab === "changes") {
      loadWorkingDiff(
        activeRepoPath,
        selectedChange,
        ignoreWhitespace,
        forceLoadDiff
      );
    } else {
      loadCommitDiff(
        activeRepoPath,
        selectedCommitHash,
        selectedCommitFile,
        ignoreWhitespace,
        forceLoadDiff
      );
    }
  }, [
    activeRepoPath,
    activeTab,
    selectedChange,
    selectedCommitHash,
    selectedCommitFile,
    ignoreWhitespace,
    forceLoadDiff,
    loadWorkingDiff,
    loadCommitDiff,
  ]);

  const handleRefresh = useCallback(async () => {
    if (!activeRepoPath) return;
    const result = await loadRepositoryData(
      activeRepoPath,
      debouncedCommitFilter,
      true
    );
    if (!result) return;

    if (activeTab === "changes") {
      await loadWorkingDiff(
        activeRepoPath,
        result.nextChange,
        ignoreWhitespace,
        forceLoadDiff
      );
    } else if (result.nextHash) {
      const curFile = selectedCommitFileRef.current;
      await loadCommitDetail(
        activeRepoPath,
        result.nextHash,
        curFile ? commitFileKey(curFile) : undefined
      );
    }
  }, [
    activeRepoPath,
    debouncedCommitFilter,
    activeTab,
    ignoreWhitespace,
    forceLoadDiff,
    loadRepositoryData,
    loadWorkingDiff,
    loadCommitDetail,
  ]);

  // Auto-refresh on window focus (throttled to avoid double-triggering after dialogs).
  useEffect(() => {
    const onFocus = () => {
      if (!activeRepoPath || addModalOpen) return;
      if (Date.now() - lastRefreshMsRef.current < 2000) return;
      handleRefresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [activeRepoPath, addModalOpen, handleRefresh]);

  // Cmd+R / Ctrl+R refreshes Git data instead of reloading the webview.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        handleRefresh();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleRefresh]);

  const handleSwitchBranch = useCallback(
    async (branch: string) => {
      if (!activeRepoPath) return;
      setAppError("");
      try {
        const info = await GitService.SwitchBranch(activeRepoPath, branch);
        setRepoInfo(info);
        await loadRepositoryData(activeRepoPath, debouncedCommitFilter, false);
      } catch (err) {
        setAppError(formatError(err));
      }
    },
    [activeRepoPath, debouncedCommitFilter, loadRepositoryData]
  );

  const handleSelectRepo = async (repoPath: string) => {
    if (repoPath === activeRepoPath) return;
    setAppError("");
    try {
      await GitService.SetActiveRepo(repoPath);
    } catch (err) {
      setAppError(formatError(err));
    }
    setChangesFilter("");
    setCommitFilter("");
    setDebouncedCommitFilter("");
    setSelectedChange(null);
    setSelectedCommitHash("");
    setForceLoadDiff(false);
    setActiveRepoPath(repoPath);
  };

  const handleAddRepo = async (repoPath: string) => {
    const info = await GitService.AddRepo(repoPath);
    const cfg = await GitService.ListRepos();
    setRepos(cfg.repos ?? []);
    setRepoInfo(info);
    setChangesFilter("");
    setCommitFilter("");
    setDebouncedCommitFilter("");
    setSelectedChange(null);
    setSelectedCommitHash("");
    setForceLoadDiff(false);
    if (info.path === activeRepoPath) {
      await loadRepositoryData(info.path, "", false);
    } else {
      setActiveRepoPath(info.path);
    }
  };

  const handleRemoveRepo = async (repoPath: string) => {
    try {
      const cfg = await GitService.RemoveRepo(repoPath);
      const nextRepos = cfg.repos ?? [];
      setRepos(nextRepos);
      if (repoPath === activeRepoPath) {
        const nextActive = cfg.activeRepo || "";
        setActiveRepoPath(nextActive);
        if (!nextActive) {
          setRepoInfo(null);
          setBranchList(null);
          setChanges([]);
          setCommits([]);
          setSelectedChange(null);
          setSelectedCommitHash("");
          setCommitDetail(null);
          setSelectedCommitFile(null);
          setDiff(null);
        }
      }
    } catch (err) {
      setAppError(formatError(err));
    }
  };

  const handleLoadMoreCommits = useCallback(async () => {
    if (!activeRepoPath || loadingMoreCommits || !hasMoreCommits) return;
    const seq = commitsSeqRef.current;
    setLoadingMoreCommits(true);
    try {
      const more = await GitService.GetCommits(
        activeRepoPath,
        commits.length,
        COMMIT_PAGE_SIZE,
        debouncedCommitFilter
      );
      if (seq !== commitsSeqRef.current) return;
      const safeMore = more ?? [];
      setCommits((prev) => {
        const existing = new Set(prev.map((c) => c.hash));
        const unique = safeMore.filter((c) => !existing.has(c.hash));
        return [...prev, ...unique];
      });
      setHasMoreCommits(safeMore.length === COMMIT_PAGE_SIZE);
    } catch (err) {
      setAppError(formatError(err));
    } finally {
      setLoadingMoreCommits(false);
    }
  }, [
    activeRepoPath,
    loadingMoreCommits,
    hasMoreCommits,
    commits.length,
    debouncedCommitFilter,
  ]);

  return (
    <div className="app-shell">
      <TopBar
        repos={repos}
        activeRepoPath={activeRepoPath}
        repoInfo={repoInfo}
        branchList={branchList}
        isRefreshing={isRefreshing}
        lastRefreshedAt={lastRefreshedAt}
        sidebarWidth={sidebarWidth}
        onSelectRepo={handleSelectRepo}
        onRemoveRepo={handleRemoveRepo}
        onOpenAddRepo={() => setAddModalOpen(true)}
        onRefresh={handleRefresh}
        onSwitchBranch={handleSwitchBranch}
      />

      {appError && (
        <div className="error-banner" role="alert">
          <span>{appError}</span>
          <button
            type="button"
            className="error-dismiss"
            onClick={() => setAppError("")}
          >
            Dismiss
          </button>
        </div>
      )}

      {!activeRepoPath ? (
        <div className="center-state">
          <FolderGit2 size={42} color="var(--text-muted)" />
          <h2 className="center-state-title">No Local Repository Selected</h2>
          <p className="center-state-desc">
            Add a local Git repository to inspect working tree changes, staged
            diffs, and commit history.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setAddModalOpen(true)}
          >
            <Plus size={14} />
            Add Local Repository
          </button>
        </div>
      ) : (
        <main className="workspace">
          <Sidebar
            width={sidebarWidth}
            activeTab={activeTab}
            onTabChange={(tab) => {
              setForceLoadDiff(false);
              setActiveTab(tab);
            }}
            changes={changes}
            changesFilter={changesFilter}
            onChangesFilterChange={setChangesFilter}
            selectedChangeKey={selectedChange ? changeFileKey(selectedChange) : ""}
            onSelectChange={(file) => {
              setForceLoadDiff(false);
              setSelectedChange(file);
            }}
            commits={commits}
            commitFilter={commitFilter}
            onCommitFilterChange={setCommitFilter}
            selectedCommitHash={selectedCommitHash}
            onSelectCommit={(hash) => {
              setForceLoadDiff(false);
              setSelectedCommitHash(hash);
            }}
            hasMoreCommits={hasMoreCommits}
            loadingMoreCommits={loadingMoreCommits}
            onLoadMoreCommits={handleLoadMoreCommits}
            hasCommits={repoInfo?.hasCommits ?? true}
            historyListRef={historyListRef}
            onFocusCommitFiles={() =>
              commitFilesListRef.current?.focus({ preventScroll: true })
            }
          />

          <div
            className="resize-handle"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize (double-click to reset)"
            onMouseDown={(e) => {
              const maxSidebar = Math.max(240, Math.min(480, window.innerWidth - 460));
              startResize(e, sidebarWidth, 200, maxSidebar, setSidebarWidth);
            }}
            onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
          />

          {activeTab === "changes" ? (
            <div className="main-pane">
              <DiffView
                diff={diff}
                loading={diffLoading}
                error={diffError}
                viewMode={viewMode}
                ignoreWhitespace={ignoreWhitespace}
                onChangeViewMode={setViewMode}
                onToggleIgnoreWhitespace={() =>
                  setIgnoreWhitespace((prev) => !prev)
                }
                onForceLoad={() => setForceLoadDiff(true)}
                emptyTitle={
                  changes.length === 0 ? "No local changes" : "No file selected"
                }
                emptyDescription={
                  changes.length === 0
                    ? "Your working tree and staging area match HEAD."
                    : "Select a changed file on the left to inspect its diff."
                }
              />
            </div>
          ) : (
            <CommitDetailPane
              detail={commitDetail}
              detailLoading={detailLoading}
              detailError={detailError}
              filesPaneWidth={filesPaneWidth}
              onStartResizeFilesPane={(e) => {
                const maxFiles = Math.max(220, Math.min(520, window.innerWidth - sidebarWidth - 260));
                startResize(e, filesPaneWidth, 180, maxFiles, setFilesPaneWidth);
              }}
              onResetFilesPaneWidth={() => setFilesPaneWidth(DEFAULT_FILES_PANE_WIDTH)}
              selectedFileKey={
                selectedCommitFile ? commitFileKey(selectedCommitFile) : ""
              }
              onSelectFile={(file) => {
                setForceLoadDiff(false);
                setSelectedCommitFile(file);
              }}
              diff={diff}
              diffLoading={diffLoading}
              diffError={diffError}
              viewMode={viewMode}
              ignoreWhitespace={ignoreWhitespace}
              onChangeViewMode={setViewMode}
              onToggleIgnoreWhitespace={() =>
                setIgnoreWhitespace((prev) => !prev)
              }
              onForceLoad={() => setForceLoadDiff(true)}
              filesListRef={commitFilesListRef}
              onFocusCommitList={() =>
                historyListRef.current?.focus({ preventScroll: true })
              }
            />
          )}
        </main>
      )}

      <AddRepoModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAdded={handleAddRepo}
      />
    </div>
  );
}

export default App;
