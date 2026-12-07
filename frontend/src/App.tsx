import { useCallback, useEffect, useRef, useState } from "react";
import { FolderGit2, Plus } from "lucide-react";
import { GitService } from "../bindings/gitnap";
import type {
  BranchInfo,
  BranchList,
  ChangedFile,
  CommitDetail,
  CommitFile,
  CommitSummary,
  DiffResult,
  RepoInfo,
} from "../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../bindings/gitnap/internal/store/models";
import { AddRepoModal } from "./components/AddRepoModal";
import { CommitDetailPane, commitFileKey } from "./components/CommitDetailPane";
import { ContributionsView } from "./components/ContributionsView";
import { DeleteBranchModal } from "./components/DeleteBranchModal";
import { DiffView, type DiffViewMode } from "./components/DiffView";
import { Sidebar, changeFileKey, type SidebarTab } from "./components/Sidebar";
import { TopBar, type SyncAction } from "./components/TopBar";
import { prewarmHighlighter } from "./lib/highlighter";
import { LRUCache } from "./lib/lruCache";

const COMMIT_PAGE_SIZE = 100;
const DEFAULT_SIDEBAR_WIDTH = 280;
const DEFAULT_FILES_PANE_WIDTH = 260;

// Commit data is immutable by SHA, so back/forward switching never refetches.
const commitDetailCache = new LRUCache<CommitDetail>(64);
const commitFileDiffCache = new LRUCache<DiffResult>(128);

function commitDetailKey(repoPath: string, hash: string): string {
  return `${repoPath}\0${hash}`;
}

function commitDiffKey(
  repoPath: string,
  hash: string,
  filePath: string,
  oldPath: string,
  ignoreWhitespace: boolean,
  forceLoad: boolean
): string {
  return `${repoPath}\0${hash}\0${filePath}\0${oldPath}\0${ignoreWhitespace ? "w" : ""}\0${forceLoad ? "force" : ""}`;
}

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
  const [syncAction, setSyncAction] = useState<SyncAction>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [branchToDelete, setBranchToDelete] = useState<BranchInfo | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityRefreshToken, setActivityRefreshToken] = useState(0);

  const [activeTab, setActiveTab] = useState<SidebarTab>("changes");

  // Changes & Commit composer state
  const [changes, setChanges] = useState<ChangedFile[]>([]);
  const [changesFilter, setChangesFilter] = useState("");
  const [selectedChange, setSelectedChange] = useState<ChangedFile | null>(null);
  const [uncheckedKeys, setUncheckedKeys] = useState<Set<string>>(() => new Set());
  const [commitSummary, setCommitSummary] = useState("");
  const [commitDescription, setCommitDescription] = useState("");
  const [isCommitting, setIsCommitting] = useState(false);

  // History state
  const [commits, setCommits] = useState<CommitSummary[]>([]);
  const [incomingCommits, setIncomingCommits] = useState<CommitSummary[]>([]);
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
  const viewModeRef = useRef<DiffViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const ignoreWhitespaceRef = useRef(ignoreWhitespace);
  ignoreWhitespaceRef.current = ignoreWhitespace;
  const [forceLoadDiff, setForceLoadDiff] = useState(false);
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");

  const handleChangeViewMode = useCallback((mode: DiffViewMode) => {
    viewModeRef.current = mode;
    setViewMode(mode);
    GitService.SetDiffPreferences(mode, ignoreWhitespaceRef.current).catch(
      (err) => {
        setAppError(formatError(err));
      }
    );
  }, []);

  const handleToggleIgnoreWhitespace = useCallback(() => {
    const next = !ignoreWhitespaceRef.current;
    ignoreWhitespaceRef.current = next;
    setIgnoreWhitespace(next);
    GitService.SetDiffPreferences(viewModeRef.current, next).catch((err) => {
      setAppError(formatError(err));
    });
  }, []);

  // Resizable pane widths
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    readSavedWidth("gitnap.sidebarWidth", DEFAULT_SIDEBAR_WIDTH, 200, 480)
  );
  const [filesPaneWidth, setFilesPaneWidth] = useState(() =>
    readSavedWidth("gitnap.filesPaneWidth", DEFAULT_FILES_PANE_WIDTH, 180, 520)
  );

  useEffect(() => {
    try {
      localStorage.setItem("gitnap.sidebarWidth", String(sidebarWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem("gitnap.filesPaneWidth", String(filesPaneWidth));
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
      const setResizeClass = (width: number) => {
        document.body.classList.remove("is-resizing", "is-resizing-min", "is-resizing-max");
        if (width <= min) {
          document.body.classList.add("is-resizing-min");
        } else if (width >= max) {
          document.body.classList.add("is-resizing-max");
        } else {
          document.body.classList.add("is-resizing");
        }
      };
      setResizeClass(initialWidth);

      const onMouseMove = (ev: MouseEvent) => {
        const next = Math.max(min, Math.min(max, initialWidth + (ev.clientX - startX)));
        setResizeClass(next);
        setter(next);
      };

      const onMouseUp = () => {
        document.body.classList.remove("is-resizing", "is-resizing-min", "is-resizing-max");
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
  const pendingCommitHashRef = useRef("");
  const diffSeqRef = useRef(0);
  const lastRefreshMsRef = useRef(Date.now());
  const isRefreshingRef = useRef(false);
  const skipNextRepoLoadPathRef = useRef("");
  const skipNextDiffKeyRef = useRef("");
  const lastLoadedCommitFilterRef = useRef<string | null>(null);

  const historyListRef = useRef<HTMLDivElement>(null);
  const commitFilesListRef = useRef<HTMLDivElement>(null);

  // Keep latest selections in refs for clean refresh reads without effect loops.
  const activeTabRef = useRef<SidebarTab>(activeTab);
  activeTabRef.current = activeTab;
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

      const cacheKey = commitDiffKey(
        repoPath,
        hash,
        file.path,
        file.oldPath ?? "",
        hideWs,
        force
      );
      const cached = commitFileDiffCache.get(cacheKey);
      if (cached) {
        if (seq !== diffSeqRef.current) return;
        setDiff(cached);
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
        commitFileDiffCache.set(cacheKey, res);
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

      const detailCacheKey = commitDetailKey(repoPath, hash);
      const cachedDetail = commitDetailCache.get(detailCacheKey);
      if (cachedDetail) {
        if (seq !== detailSeqRef.current) return;
        setCommitDetail(cachedDetail);
        const cachedFiles = cachedDetail.files ?? [];
        prewarmHighlighter(cachedFiles.map((f) => f.path));
        const cachedMatch =
          (preferredFileKey &&
            cachedFiles.find((f) => commitFileKey(f) === preferredFileKey)) ||
          cachedFiles[0] ||
          null;
        setSelectedCommitFile(cachedMatch);
        setDetailError("");
        setDetailLoading(false);
        setForceLoadDiff(false);
        return;
      }

      setDetailLoading(true);
      setDetailError("");
      try {
        const detail = await GitService.GetCommitDetail(repoPath, hash);
        if (seq !== detailSeqRef.current) return;
        commitDetailCache.set(detailCacheKey, detail);
        setCommitDetail(detail);
        const files = detail.files ?? [];
        prewarmHighlighter(files.map((f) => f.path));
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
    async (
      repoPath: string,
      query: string,
      preserveSelection: boolean,
      incomingHashes?: Set<string>
    ) => {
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
      const hasCur =
        Boolean(curHash) &&
        (safeCommits.some((c) => c.hash === curHash) ||
          Boolean(incomingHashes?.has(curHash)));
      const nextHash =
        preserveSelection && hasCur ? curHash : (safeCommits[0]?.hash ?? "");
      setSelectedCommitHash(nextHash);
      return nextHash;
    },
    []
  );

  const loadSecondaryRepoData = useCallback(
    async (
      repoPath: string,
      info: RepoInfo,
      query: string,
      preserveSelection: boolean,
      seq: number
    ) => {
      lastLoadedCommitFilterRef.current = query;
      const shouldFetchIncoming = (info.sync?.behind ?? 0) > 0;
      if (!shouldFetchIncoming) {
        setIncomingCommits([]);
      }

      const [branches, incoming, commitList] = await Promise.all([
        GitService.ListBranches(repoPath),
        shouldFetchIncoming
          ? GitService.GetIncomingCommits(repoPath)
          : Promise.resolve([]),
        GitService.GetCommits(repoPath, 0, COMMIT_PAGE_SIZE, query),
      ]);
      if (seq !== repoSeqRef.current) return "";

      const safeIncoming = incoming ?? [];
      const safeCommits = commitList ?? [];
      const incomingSet = new Set(safeIncoming.map((c) => c.hash));

      // Synchronize commit list state with monotonic guard.
      const cSeq = ++commitsSeqRef.current;
      if (cSeq === commitsSeqRef.current) {
        setCommits(safeCommits);
        setHasMoreCommits(safeCommits.length === COMMIT_PAGE_SIZE);
      }

      setBranchList(branches ?? null);
      setIncomingCommits(safeIncoming);

      const pendingHash = pendingCommitHashRef.current;
      if (pendingHash) {
        pendingCommitHashRef.current = "";
      }
      const curHash = selectedCommitHashRef.current;
      const keepCurHash =
        preserveSelection &&
        Boolean(curHash) &&
        (safeCommits.some((c) => c.hash === curHash) ||
          incomingSet.has(curHash));
      const nextHash = pendingHash
        ? pendingHash
        : keepCurHash
          ? curHash
          : (safeCommits[0]?.hash ?? safeIncoming[0]?.hash ?? "");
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
        setUncheckedKeys(new Set());
        setCommits([]);
        setIncomingCommits([]);
        setSelectedCommitHash("");
        setCommitDetail(null);
        setSelectedCommitFile(null);
        setDiff(null);
        lastLoadedCommitFilterRef.current = null;
        return null;
      }

      lastRefreshMsRef.current = Date.now();
      isRefreshingRef.current = true;
      setIsRefreshing(true);
      setAppError("");
      try {
        const snap = await GitService.GetRepoSnapshot(repoPath);
        if (seq !== repoSeqRef.current) return null;

        const info = snap.info;
        const safeChanges = snap.changes ?? [];

        setRepoInfo(info);
        setChanges(safeChanges);
        prewarmHighlighter(safeChanges.map((c) => c.path));
        setLastRefreshedAt(new Date());
        lastRefreshMsRef.current = Date.now();

        // Prune uncheckedKeys for files that are no longer changed.
        const currentKeys = new Set(safeChanges.map(changeFileKey));
        setUncheckedKeys((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          for (const k of prev) {
            if (currentKeys.has(k)) next.add(k);
          }
          return next.size === prev.size ? prev : next;
        });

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

        const secondaryPromise = loadSecondaryRepoData(
          repoPath,
          info,
          query,
          preserveSelection,
          seq
        ).catch((err) => {
          if (seq === repoSeqRef.current) {
            setAppError(formatError(err));
          }
          return "";
        });

        let nextHash = "";
        if (activeTabRef.current === "history") {
          nextHash = await secondaryPromise;
          if (seq !== repoSeqRef.current) return null;
        }

        return { nextChange, nextHash };
      } catch (err) {
        if (seq !== repoSeqRef.current) return null;
        setAppError(formatError(err));
        return null;
      } finally {
        if (seq === repoSeqRef.current) {
          isRefreshingRef.current = false;
          setIsRefreshing(false);
        }
      }
    },
    [loadSecondaryRepoData]
  );

  // Initial startup load using Go-prewarmed snapshot (single IPC round-trip).
  useEffect(() => {
    GitService.GetStartupSnapshot()
      .then((snap) => {
        const cfg = snap.config;
        const savedViewMode: DiffViewMode =
          cfg.diffViewMode === "split" ? "split" : "unified";
        const savedIgnoreWhitespace = Boolean(cfg.ignoreWhitespace);
        viewModeRef.current = savedViewMode;
        ignoreWhitespaceRef.current = savedIgnoreWhitespace;
        setViewMode(savedViewMode);
        setIgnoreWhitespace(savedIgnoreWhitespace);

        const repoList = cfg.repos ?? [];
        setRepos(repoList);
        const initialPath =
          snap.activeRepo ||
          cfg.activeRepo ||
          (repoList.length > 0 ? repoList[0].path : "");

        if (snap.error) {
          setAppError(snap.error);
        }

        if (initialPath && snap.repoInfo) {
          const seq = ++repoSeqRef.current;
          const safeChanges = snap.changes ?? [];
          const firstChange = safeChanges[0] ?? null;

          skipNextRepoLoadPathRef.current = initialPath;
          lastLoadedCommitFilterRef.current = "";
          lastRefreshMsRef.current = Date.now();

          setRepoInfo(snap.repoInfo);
          setChanges(safeChanges);
          prewarmHighlighter(safeChanges.map((c) => c.path));
          setSelectedChange(firstChange);
          setLastRefreshedAt(new Date());

          if (snap.firstDiff && snap.firstDiffKey && firstChange) {
            const wsFlag = savedIgnoreWhitespace ? "w" : "";
            skipNextDiffKeyRef.current = `${initialPath}\0${snap.firstDiffKey}\0${wsFlag}\0`;
            setDiff(snap.firstDiff);
            setDiffError("");
            setDiffLoading(false);
          }

          setActiveRepoPath(initialPath);

          // Load branches, commits, and (when behind > 0) incoming commits in background.
          loadSecondaryRepoData(
            initialPath,
            snap.repoInfo,
            "",
            false,
            seq
          ).catch((err) => {
            if (seq === repoSeqRef.current) {
              setAppError(formatError(err));
            }
          });
        } else {
          prewarmHighlighter([]);
          setActiveRepoPath(initialPath);
        }

        if (typeof performance !== "undefined" && performance.mark) {
          performance.mark("gitnap:startup-hydrated");
        }
      })
      .catch((err) => {
        setAppError(formatError(err));
      });
  }, [loadSecondaryRepoData]);

  // Load repository when activeRepoPath changes.
  useEffect(() => {
    if (!activeRepoPath) return;
    if (skipNextRepoLoadPathRef.current === activeRepoPath) {
      skipNextRepoLoadPathRef.current = "";
      return;
    }
    loadRepositoryData(activeRepoPath, "", false);
  }, [activeRepoPath, loadRepositoryData]);

  // Reload commit list only when debouncedCommitFilter actually changes from what was loaded.
  useEffect(() => {
    if (!activeRepoPath) return;
    if (debouncedCommitFilter === lastLoadedCommitFilterRef.current) return;
    lastLoadedCommitFilterRef.current = debouncedCommitFilter;
    loadCommitsList(activeRepoPath, debouncedCommitFilter, false).catch((err) => {
      setAppError(formatError(err));
    });
  }, [activeRepoPath, debouncedCommitFilter, loadCommitsList]);

  // Fetch commit detail only when the History tab is active.
  useEffect(() => {
    if (activeTab !== "history") return;
    if (!activeRepoPath || !selectedCommitHash) {
      setCommitDetail(null);
      setSelectedCommitFile(null);
      return;
    }
    loadCommitDetail(activeRepoPath, selectedCommitHash);
  }, [activeRepoPath, activeTab, selectedCommitHash, loadCommitDetail]);

  // Fetch diff whenever active tab, selected file, whitespace option, or forceLoad changes.
  // The commitDetail.hash guard kills the wasted GetCommitFileDiff that would
  // otherwise fire with the new hash + the previous commit's file while the
  // new commit detail is still loading.
  const loadedCommitHash = commitDetail?.hash;
  useEffect(() => {
    if (!activeRepoPath) return;
    if (activeTab === "changes") {
      if (selectedChange) {
        const key = `${activeRepoPath}\0${changeFileKey(selectedChange)}\0${ignoreWhitespace ? "w" : ""}\0${forceLoadDiff ? "force" : ""}`;
        if (skipNextDiffKeyRef.current === key) {
          skipNextDiffKeyRef.current = "";
          return;
        }
      }
      loadWorkingDiff(
        activeRepoPath,
        selectedChange,
        ignoreWhitespace,
        forceLoadDiff
      );
    } else {
      if (!loadedCommitHash || loadedCommitHash !== selectedCommitHash) {
        return;
      }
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
    loadedCommitHash,
    ignoreWhitespace,
    forceLoadDiff,
    loadWorkingDiff,
    loadCommitDiff,
  ]);

  const handleRefresh = useCallback(async () => {
    if (activityOpen) {
      setActivityRefreshToken((n) => n + 1);
      if (!activeRepoPath) return;
    }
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
    activityOpen,
    activeRepoPath,
    debouncedCommitFilter,
    activeTab,
    ignoreWhitespace,
    forceLoadDiff,
    loadRepositoryData,
    loadWorkingDiff,
    loadCommitDetail,
  ]);

  // Auto-refresh on window focus (throttled to avoid double-triggering after startup/dialogs).
  useEffect(() => {
    const onFocus = () => {
      if (!activeRepoPath || addModalOpen || branchToDelete !== null || isRefreshingRef.current) return;
      if (Date.now() - lastRefreshMsRef.current < 2000) return;
      handleRefresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [activeRepoPath, addModalOpen, branchToDelete, handleRefresh]);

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

  const handleConfirmDeleteBranch = useCallback(
    async (branchName: string, force: boolean) => {
      if (!activeRepoPath) return;
      await GitService.DeleteBranch(activeRepoPath, branchName, force);
      await loadRepositoryData(activeRepoPath, debouncedCommitFilter, true);
    },
    [activeRepoPath, debouncedCommitFilter, loadRepositoryData]
  );

  const runSyncAction = useCallback(
    async (action: Exclude<SyncAction, null>, fn: (path: string) => Promise<RepoInfo>) => {
      if (!activeRepoPath || syncAction !== null) return;
      setSyncAction(action);
      setAppError("");
      try {
        const info = await fn(activeRepoPath);
        setRepoInfo(info);
        await loadRepositoryData(activeRepoPath, debouncedCommitFilter, true);
      } catch (err) {
        setAppError(formatError(err));
      } finally {
        setSyncAction(null);
      }
    },
    [activeRepoPath, syncAction, debouncedCommitFilter, loadRepositoryData]
  );

  const handleFetch = useCallback(
    () => runSyncAction("fetch", (p) => GitService.FetchRemote(p)),
    [runSyncAction]
  );
  const handlePull = useCallback(
    () => runSyncAction("pull", (p) => GitService.PullBranch(p)),
    [runSyncAction]
  );
  const handlePush = useCallback(
    () => runSyncAction("push", (p) => GitService.PushBranch(p)),
    [runSyncAction]
  );

  const handleToggleFileCheck = useCallback((key: string) => {
    setUncheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const handleToggleAllCheck = useCallback(() => {
    setUncheckedKeys((prev) => {
      const allSelected = changes.every((f) => !prev.has(changeFileKey(f)));
      if (allSelected) {
        return new Set(changes.map(changeFileKey));
      }
      return new Set();
    });
  }, [changes]);

  const handleCommit = useCallback(async () => {
    if (!activeRepoPath || isCommitting) return;
    const selectedPaths = changes
      .filter((f) => !uncheckedKeys.has(changeFileKey(f)))
      .map((f) => f.path);
    if (selectedPaths.length === 0 || !commitSummary.trim()) return;

    setIsCommitting(true);
    setAppError("");
    try {
      const info = await GitService.CommitChanges(
        activeRepoPath,
        commitSummary,
        commitDescription,
        selectedPaths
      );
      setRepoInfo(info);
      setCommitSummary("");
      setCommitDescription("");
      setUncheckedKeys(new Set());
      const res = await loadRepositoryData(activeRepoPath, debouncedCommitFilter, false);
      if (res && activeTab === "changes") {
        await loadWorkingDiff(
          activeRepoPath,
          res.nextChange,
          ignoreWhitespace,
          false
        );
      }
    } catch (err) {
      setAppError(formatError(err));
    } finally {
      setIsCommitting(false);
    }
  }, [
    activeRepoPath,
    isCommitting,
    changes,
    uncheckedKeys,
    commitSummary,
    commitDescription,
    debouncedCommitFilter,
    activeTab,
    ignoreWhitespace,
    loadRepositoryData,
    loadWorkingDiff,
  ]);

  const handleSelectRepo = async (repoPath: string) => {
    setActivityOpen(false);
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
    setUncheckedKeys(new Set());
    setCommitSummary("");
    setCommitDescription("");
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
    setUncheckedKeys(new Set());
    setCommitSummary("");
    setCommitDescription("");
    setSelectedCommitHash("");
    setForceLoadDiff(false);
    if (info.path === activeRepoPath) {
      await loadRepositoryData(info.path, "", false);
    } else {
      setActiveRepoPath(info.path);
    }
  };

  const handleRemoveRepo = async (repoPath: string) => {
    // Drop cached entries for the removed repo; commit SHAs are otherwise immutable.
    const repoPrefix = repoPath + String.fromCharCode(0);
    commitDetailCache.invalidatePrefix(repoPrefix);
    commitFileDiffCache.invalidatePrefix(repoPrefix);
    try {
      const cfg = await GitService.RemoveRepo(repoPath);
      const nextRepos = cfg.repos ?? [];
      setRepos(nextRepos);
      if (repoPath === activeRepoPath) {
        const nextActive = cfg.activeRepo || "";
        setActiveRepoPath(nextActive);
        if (!nextActive) {
          lastLoadedCommitFilterRef.current = null;
          setRepoInfo(null);
          setBranchList(null);
          setChanges([]);
          setUncheckedKeys(new Set());
          setCommits([]);
          setIncomingCommits([]);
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
        syncAction={syncAction}
        lastRefreshedAt={lastRefreshedAt}
        sidebarWidth={sidebarWidth}
        activityOpen={activityOpen}
        onToggleActivity={() => setActivityOpen((prev) => !prev)}
        onSelectRepo={handleSelectRepo}
        onRemoveRepo={handleRemoveRepo}
        onOpenAddRepo={() => setAddModalOpen(true)}
        onRefresh={handleRefresh}
        onSwitchBranch={handleSwitchBranch}
        onRequestDeleteBranch={(b) => setBranchToDelete(b)}
        onFetch={handleFetch}
        onPull={handlePull}
        onPush={handlePush}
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

      {activityOpen && repos.length > 0 ? (
        <ContributionsView
          repos={repos}
          refreshToken={activityRefreshToken}
          onOpenRepoHistory={(repoPath) => {
            setActiveTab("history");
            setActivityOpen(false);
            if (repoPath !== activeRepoPath) {
              void handleSelectRepo(repoPath);
            }
          }}
          onOpenRepoCommit={(repoPath, hash) => {
            setActiveTab("history");
            setActivityOpen(false);
            setForceLoadDiff(false);
            if (repoPath === activeRepoPath) {
              setCommitFilter("");
              setDebouncedCommitFilter("");
              setSelectedCommitFile(null);
              setDiff(null);
              setDiffError("");
              setSelectedCommitHash(hash);
            } else {
              pendingCommitHashRef.current = hash;
              void handleSelectRepo(repoPath);
            }
          }}
        />
      ) : !activeRepoPath ? (
        <div className="center-state">
          <FolderGit2 size={42} color="var(--text-muted)" />
          <h2 className="center-state-title">No Local Repository Selected</h2>
          <p className="center-state-desc">
            Add a local Git repository to inspect working tree changes, commit
            updates, manage branches, and sync with remotes.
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
            uncheckedKeys={uncheckedKeys}
            onToggleFileCheck={handleToggleFileCheck}
            onToggleAllCheck={handleToggleAllCheck}
            commitSummary={commitSummary}
            onCommitSummaryChange={setCommitSummary}
            commitDescription={commitDescription}
            onCommitDescriptionChange={setCommitDescription}
            onCommit={handleCommit}
            isCommitting={isCommitting}
            currentBranch={repoInfo?.branch ?? ""}
            isDetached={repoInfo?.isDetached ?? false}
            commits={commits}
            incomingCommits={incomingCommits}
            upstreamName={repoInfo?.sync?.upstream ?? ""}
            aheadCount={repoInfo?.sync?.ahead ?? 0}
            commitFilter={commitFilter}
            onCommitFilterChange={setCommitFilter}
            selectedCommitHash={selectedCommitHash}
            onSelectCommit={(hash) => {
              if (hash === selectedCommitHash) return;
              setForceLoadDiff(false);
              // Drop the previous commit's file/diff immediately so neither
              // lingers while the new commit detail loads.
              setSelectedCommitFile(null);
              setDiff(null);
              setDiffError("");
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
                onChangeViewMode={handleChangeViewMode}
                onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
                onForceLoad={() => setForceLoadDiff(true)}
                scrollResetKey={`${activeRepoPath}:changes:${selectedChange ? changeFileKey(selectedChange) : ""}`}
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
              onChangeViewMode={handleChangeViewMode}
              onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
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

      <DeleteBranchModal
        branch={branchToDelete}
        isDefault={
          Boolean(branchToDelete) &&
          branchToDelete?.name === branchList?.defaultBranch
        }
        onClose={() => setBranchToDelete(null)}
        onConfirmDelete={handleConfirmDeleteBranch}
      />
    </div>
  );
}

export default App;
