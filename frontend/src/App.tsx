import { batch, computed, shallowEqual, signal, type Context } from "underreact";
import { GitService } from "../bindings/gitnap";
import type {
  BranchInfo,
  BranchList,
  ChangedFile,
  CommitDetail,
  CommitFile,
  CommitSummary,
  DiffResult,
  DiscardTarget,
  RepoInfo,
} from "../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../bindings/gitnap/internal/store/models";
import { AddRepoModal } from "./components/AddRepoModal";
import {
  CommitContextMenu,
  type CommitContextMenuState,
} from "./components/CommitContextMenu";
import { CommitDetailPane, commitFileKey } from "./components/CommitDetailPane";
import { ContributionsView } from "./components/ContributionsView";
import {
  CreateBranchModal,
  type CreateBranchTarget,
} from "./components/CreateBranchModal";
import {
  CreateTagModal,
  type CommitActionTarget,
} from "./components/CreateTagModal";
import { DeleteBranchModal } from "./components/DeleteBranchModal";
import {
  DeleteTagModal,
  type DeleteTagTarget,
} from "./components/DeleteTagModal";
import { DiscardChangesModal } from "./components/DiscardChangesModal";
import {
  FileContextMenu,
  type FileContextMenuState,
} from "./components/FileContextMenu";
import { DiffView, type DiffViewMode } from "./components/DiffView";
import { FolderGit2, Plus } from "./components/Icons";
import { Sidebar, changeFileKey, type SidebarTab } from "./components/Sidebar";
import { TopBar, type SyncAction } from "./components/TopBar";
import { LRUCache } from "./lib/lruCache";

const COMMIT_PAGE_SIZE = 100;
const DEFAULT_SIDEBAR_WIDTH = 280;
const DEFAULT_FILES_PANE_WIDTH = 260;

// Keep frontend caches tiny and bounded so WKWebView does not retain large
// diffs, Base64 image payloads, or transitively pinned highlight buffers.
const FRONTEND_MAX_CACHED_DIFF_BYTES = 256 * 1024;
const FRONTEND_MAX_CACHED_DIFF_LINES = 2500;
const FRONTEND_MAX_CACHED_DIFF_SEGMENTS = 15000;

const commitDetailCache = new LRUCache<CommitDetail>(16);
const commitFileDiffCache = new LRUCache<DiffResult>(4);

function isCacheableCommitDiff(res: DiffResult): boolean {
  if (res.imageDiff) return false;
  if (res.byteSize > FRONTEND_MAX_CACHED_DIFF_BYTES) return false;
  if (res.lineCount > FRONTEND_MAX_CACHED_DIFF_LINES) return false;
  const hunks = res.hunks;
  if (!hunks || hunks.length === 0) return true;
  let segments = 0;
  for (const hunk of hunks) {
    const lines = hunk.lines;
    if (!lines) continue;
    for (const line of lines) {
      segments += line.segments ? line.segments.length : 1;
      if (segments > FRONTEND_MAX_CACHED_DIFF_SEGMENTS) {
        return false;
      }
    }
  }
  return true;
}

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

function readSavedWidth(
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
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

function changesListSignature(list: ChangedFile[]): string {
  return list.map((f) => `${changeFileKey(f)}:${f.rawStatus}`).join("\n");
}

export function App(_props: Record<string, never>, ctx: Context) {
  const repos = signal<RepoEntry[]>([]);
  const activeRepoPath = signal("");
  const repoInfo = signal<RepoInfo | null>(null);
  const branchList = signal<BranchList | null>(null);
  const appError = signal("");
  const isRefreshing = signal(false);
  const syncAction = signal<SyncAction>(null);
  const lastRefreshedAt = signal<Date | null>(null);
  const addModalOpen = signal(false);
  const branchToDelete = signal<BranchInfo | null>(null);
  const commitMenu = signal<CommitContextMenuState | null>(null);
  const fileMenu = signal<FileContextMenuState | null>(null);
  const tagModalTarget = signal<CommitActionTarget | null>(null);
  const branchModalTarget = signal<CreateBranchTarget | null>(null);
  const deleteTagTarget = signal<DeleteTagTarget | null>(null);
  const discardTargets = signal<DiscardTarget[] | null>(null);
  const pushingTag = signal("");
  const activityOpen = signal(false);
  const activityRefreshToken = signal(0);

  const activeTab = signal<SidebarTab>("changes");

  // Changes & Commit composer state
  const changes = signal<ChangedFile[]>([]);
  const changesFilter = signal("");
  const selectedChange = signal<ChangedFile | null>(null);
  const uncheckedKeys = signal<Set<string>>(new Set());
  const commitSummary = signal("");
  const commitDescription = signal("");
  const isCommitting = signal(false);
  const amendMode = signal(false);
  const isUndoing = signal(false);

  // History state
  const commits = signal<CommitSummary[]>([]);
  const incomingCommits = signal<CommitSummary[]>([]);
  const commitFilter = signal("");
  const debouncedCommitFilter = signal("");
  const hasMoreCommits = signal(false);
  const loadingMoreCommits = signal(false);
  const selectedCommitHash = signal("");
  const commitDetail = signal<CommitDetail | null>(null);
  const detailLoading = signal(false);
  const detailError = signal("");
  const selectedCommitFile = signal<CommitFile | null>(null);

  // Diff viewer state & preferences
  const viewMode = signal<DiffViewMode>("unified");
  const ignoreWhitespace = signal(false);
  const forceLoadDiff = signal(false);
  const diff = signal<DiffResult | null>(null);
  const diffLoading = signal(false);
  const diffError = signal("");

  const handleChangeViewMode = (mode: DiffViewMode) => {
    viewMode.set(mode);
    GitService.SetDiffPreferences(mode, ignoreWhitespace.peek()).catch((err) => {
      appError.set(formatError(err));
    });
  };

  const handleToggleIgnoreWhitespace = () => {
    const next = !ignoreWhitespace.peek();
    ignoreWhitespace.set(next);
    GitService.SetDiffPreferences(viewMode.peek(), next).catch((err) => {
      appError.set(formatError(err));
    });
  };

  // Resizable pane widths
  const sidebarWidth = signal(
    readSavedWidth("gitnap.sidebarWidth", DEFAULT_SIDEBAR_WIDTH, 200, 480)
  );
  const filesPaneWidth = signal(
    readSavedWidth("gitnap.filesPaneWidth", DEFAULT_FILES_PANE_WIDTH, 180, 520)
  );

  ctx.watch(
    sidebarWidth,
    (w) => {
      try {
        localStorage.setItem("gitnap.sidebarWidth", String(w));
      } catch {
        // Ignore storage errors.
      }
    },
    { immediate: false }
  );

  ctx.watch(
    filesPaneWidth,
    (w) => {
      try {
        localStorage.setItem("gitnap.filesPaneWidth", String(w));
      } catch {
        // Ignore storage errors.
      }
    },
    { immediate: false }
  );

  let stopActiveResize: (() => void) | null = null;
  ctx.defer(() => {
    stopActiveResize?.();
  });

  const startResize = (
    e: MouseEvent,
    initialWidth: number,
    min: number,
    max: number,
    setter: (w: number) => void
  ) => {
    e.preventDefault();
    stopActiveResize?.();
    const startX = e.clientX;
    const setResizeClass = (width: number) => {
      document.body.classList.remove(
        "is-resizing",
        "is-resizing-min",
        "is-resizing-max"
      );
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
      const next = Math.max(
        min,
        Math.min(max, initialWidth + (ev.clientX - startX))
      );
      setResizeClass(next);
      setter(next);
    };

    const cleanup = () => {
      document.body.classList.remove(
        "is-resizing",
        "is-resizing-min",
        "is-resizing-max"
      );
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", cleanup);
      if (stopActiveResize === cleanup) {
        stopActiveResize = null;
      }
    };

    stopActiveResize = cleanup;
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", cleanup);
  };

  // Monotonic sequence counters to guard against stale async responses.
  let repoSeq = 0;
  let commitsSeq = 0;
  let detailSeq = 0;
  let pendingCommitHash = "";
  let diffSeq = 0;
  let activeDiffAbort: AbortController | null = null;
  ctx.defer(() => {
    activeDiffAbort?.abort();
    activeDiffAbort = null;
  });
  let lastRefreshMs = Date.now();
  let skipNextRepoLoadPath = "";
  let skipNextDiffKey = "";
  let lastLoadedCommitFilter: string | null = null;
  let changesSnapshotVersion = 0;
  let reconciledSnapshotVersion = -1;
  let reconciledChangeKey = "";
  let isReconcilingChanges = false;
  let sseConnected = false;

  let historyListEl: HTMLDivElement | null = null;
  let commitFilesListEl: HTMLDivElement | null = null;

  // Debounce commit search input so rapid typing doesn't spam git log.
  ctx.watch(
    commitFilter,
    (val, onCleanup) => {
      const timer = window.setTimeout(() => {
        debouncedCommitFilter.set(val);
      }, 200);
      onCleanup(() => window.clearTimeout(timer));
    },
    { immediate: false }
  );

  const reconcileStaleWorkingChange = async (
    repoPath: string,
    file: ChangedFile
  ) => {
    if (
      !repoPath ||
      repoPath !== activeRepoPath.peek() ||
      activeTab.peek() !== "changes" ||
      isRefreshing.peek() ||
      isReconcilingChanges
    ) {
      return;
    }
    const key = changeFileKey(file);
    if (
      reconciledSnapshotVersion === changesSnapshotVersion &&
      reconciledChangeKey === key
    ) {
      return;
    }
    reconciledSnapshotVersion = changesSnapshotVersion;
    reconciledChangeKey = key;
    isReconcilingChanges = true;
    const seq = repoSeq;
    try {
      const snap = await GitService.GetRepoSnapshot(repoPath);
      if (
        ctx.signal.aborted ||
        seq !== repoSeq ||
        repoPath !== activeRepoPath.peek()
      ) {
        return;
      }
      const nextChanges = snap.changes ?? [];
      if (changesListSignature(nextChanges) === changesListSignature(changes.peek())) {
        return;
      }
      const nextSeq = ++repoSeq;
      const info = snap.info;
      changesSnapshotVersion += 1;
      lastRefreshMs = Date.now();

      const currentKeys = new Set(nextChanges.map(changeFileKey));
      const curChange = selectedChange.peek();
      const nextChange = curChange
        ? (nextChanges.find(
            (f) => changeFileKey(f) === changeFileKey(curChange)
          ) ??
          nextChanges[0] ??
          null)
        : (nextChanges[0] ?? null);

      batch(() => {
        repoInfo.set(info);
        changes.set(nextChanges);
        lastRefreshedAt.set(new Date());
        uncheckedKeys.update((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          for (const k of prev) {
            if (currentKeys.has(k)) next.add(k);
          }
          return next.size === prev.size ? prev : next;
        });
        selectedChange.set(nextChange);
      });

      void loadSecondaryRepoData(
        repoPath,
        info,
        debouncedCommitFilter.peek(),
        true,
        nextSeq
      ).catch((err) => {
        if (nextSeq === repoSeq) {
          appError.set(formatError(err));
        }
      });
    } catch {
      // Ignore background reconciliation failures; user-facing error is already shown.
    } finally {
      isReconcilingChanges = false;
    }
  };

  const loadWorkingDiff = async (
    repoPath: string,
    file: ChangedFile | null,
    hideWs: boolean,
    force: boolean
  ) => {
    const seq = ++diffSeq;
    activeDiffAbort?.abort();
    activeDiffAbort = null;
    if (!repoPath || !file) {
      batch(() => {
        diff.set(null);
        diffError.set("");
        diffLoading.set(false);
      });
      return;
    }

    const controller = new AbortController();
    activeDiffAbort = controller;

    batch(() => {
      diffLoading.set(true);
      diffError.set("");
    });
    try {
      const res = await GitService.GetWorkingFileDiff(
        repoPath,
        file.path,
        file.oldPath ?? "",
        file.status,
        hideWs,
        force,
        controller.signal
      );
      if (seq !== diffSeq || controller.signal.aborted) return;
      diff.set(res);

      const isEmptyDiff =
        !res.isBinary &&
        !res.isTooLarge &&
        !res.imageDiff &&
        (!res.hunks || res.hunks.length === 0);
      if (isEmptyDiff) {
        void reconcileStaleWorkingChange(repoPath, file);
      }
    } catch (err) {
      if (seq !== diffSeq || controller.signal.aborted) return;
      batch(() => {
        diff.set(null);
        diffError.set(formatError(err));
      });
      void reconcileStaleWorkingChange(repoPath, file);
    } finally {
      if (activeDiffAbort === controller) {
        activeDiffAbort = null;
      }
      if (seq === diffSeq) {
        diffLoading.set(false);
      }
    }
  };

  const loadCommitDiff = async (
    repoPath: string,
    hash: string,
    file: CommitFile | null,
    hideWs: boolean,
    force: boolean
  ) => {
    const seq = ++diffSeq;
    activeDiffAbort?.abort();
    activeDiffAbort = null;
    if (!repoPath || !hash || !file) {
      batch(() => {
        diff.set(null);
        diffError.set("");
        diffLoading.set(false);
      });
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
      if (seq !== diffSeq) return;
      batch(() => {
        diff.set(cached);
        diffError.set("");
        diffLoading.set(false);
      });
      return;
    }

    const controller = new AbortController();
    activeDiffAbort = controller;

    batch(() => {
      diffLoading.set(true);
      diffError.set("");
    });
    try {
      const res = await GitService.GetCommitFileDiff(
        repoPath,
        hash,
        file.path,
        file.oldPath ?? "",
        hideWs,
        force,
        controller.signal
      );
      if (seq !== diffSeq || controller.signal.aborted) return;
      if (isCacheableCommitDiff(res)) {
        commitFileDiffCache.set(cacheKey, res);
      }
      diff.set(res);
    } catch (err) {
      if (seq !== diffSeq || controller.signal.aborted) return;
      batch(() => {
        diff.set(null);
        diffError.set(formatError(err));
      });
    } finally {
      if (activeDiffAbort === controller) {
        activeDiffAbort = null;
      }
      if (seq === diffSeq) {
        diffLoading.set(false);
      }
    }
  };

  const loadCommitDetail = async (
    repoPath: string,
    hash: string,
    preferredFileKey?: string
  ) => {
    const seq = ++detailSeq;
    if (!repoPath || !hash) {
      batch(() => {
        commitDetail.set(null);
        selectedCommitFile.set(null);
        detailError.set("");
        detailLoading.set(false);
      });
      return;
    }

    const detailCacheKey = commitDetailKey(repoPath, hash);
    const cachedDetail = commitDetailCache.get(detailCacheKey);
    if (cachedDetail) {
      if (seq !== detailSeq) return;
      const cachedFiles = cachedDetail.files ?? [];
      const cachedMatch =
        (preferredFileKey &&
          cachedFiles.find((f) => commitFileKey(f) === preferredFileKey)) ||
        cachedFiles[0] ||
        null;
      batch(() => {
        commitDetail.set(cachedDetail);
        selectedCommitFile.set(cachedMatch);
        detailError.set("");
        detailLoading.set(false);
        forceLoadDiff.set(false);
      });
      return;
    }

    batch(() => {
      detailLoading.set(true);
      detailError.set("");
    });
    try {
      const detail = await GitService.GetCommitDetail(repoPath, hash);
      if (seq !== detailSeq) return;
      commitDetailCache.set(detailCacheKey, detail);
      const files = detail.files ?? [];
      const match =
        (preferredFileKey &&
          files.find((f) => commitFileKey(f) === preferredFileKey)) ||
        files[0] ||
        null;
      batch(() => {
        commitDetail.set(detail);
        selectedCommitFile.set(match);
        forceLoadDiff.set(false);
      });
    } catch (err) {
      if (seq !== detailSeq) return;
      batch(() => {
        commitDetail.set(null);
        selectedCommitFile.set(null);
        detailError.set(formatError(err));
      });
    } finally {
      if (seq === detailSeq) {
        detailLoading.set(false);
      }
    }
  };

  const loadCommitsList = async (
    repoPath: string,
    query: string,
    preserveSelection: boolean,
    incomingHashes?: Set<string>
  ) => {
    const seq = ++commitsSeq;
    if (!repoPath) return "";
    const commitList = await GitService.GetCommits(
      repoPath,
      0,
      COMMIT_PAGE_SIZE,
      query
    );
    if (seq !== commitsSeq) return "";

    const safeCommits = commitList ?? [];
    const curHash = selectedCommitHash.peek();
    const hasCur =
      Boolean(curHash) &&
      (safeCommits.some((c) => c.hash === curHash) ||
        Boolean(incomingHashes?.has(curHash)));
    const nextHash =
      preserveSelection && hasCur ? curHash : (safeCommits[0]?.hash ?? "");
    batch(() => {
      commits.set(safeCommits);
      hasMoreCommits.set(safeCommits.length === COMMIT_PAGE_SIZE);
      selectedCommitHash.set(nextHash);
    });
    return nextHash;
  };

  const loadSecondaryRepoData = async (
    repoPath: string,
    info: RepoInfo,
    query: string,
    preserveSelection: boolean,
    seq: number
  ) => {
    lastLoadedCommitFilter = query;
    const shouldFetchIncoming = (info.sync?.behind ?? 0) > 0;
    if (!shouldFetchIncoming) {
      incomingCommits.set([]);
    }

    const [branches, incoming, commitList] = await Promise.all([
      GitService.ListBranches(repoPath),
      shouldFetchIncoming
        ? GitService.GetIncomingCommits(repoPath)
        : Promise.resolve([]),
      GitService.GetCommits(repoPath, 0, COMMIT_PAGE_SIZE, query),
    ]);
    if (seq !== repoSeq) return "";

    const safeIncoming = incoming ?? [];
    const safeCommits = commitList ?? [];
    const incomingSet = new Set(safeIncoming.map((c) => c.hash));

    const cSeq = ++commitsSeq;
    const pendingHash = pendingCommitHash;
    if (pendingHash) {
      pendingCommitHash = "";
    }
    const curHash = selectedCommitHash.peek();
    const keepCurHash =
      preserveSelection &&
      Boolean(curHash) &&
      (safeCommits.some((c) => c.hash === curHash) || incomingSet.has(curHash));
    const nextHash = pendingHash
      ? pendingHash
      : keepCurHash
        ? curHash
        : (safeCommits[0]?.hash ?? safeIncoming[0]?.hash ?? "");

    batch(() => {
      if (cSeq === commitsSeq) {
        commits.set(safeCommits);
        hasMoreCommits.set(safeCommits.length === COMMIT_PAGE_SIZE);
      }
      branchList.set(branches ?? null);
      incomingCommits.set(safeIncoming);
      selectedCommitHash.set(nextHash);
    });
    return nextHash;
  };

  const loadRepositoryData = async (
    repoPath: string,
    query: string,
    preserveSelection: boolean
  ) => {
    const seq = ++repoSeq;
    if (!repoPath) {
      lastLoadedCommitFilter = null;
      batch(() => {
        repoInfo.set(null);
        branchList.set(null);
        changes.set([]);
        selectedChange.set(null);
        uncheckedKeys.set(new Set());
        commits.set([]);
        incomingCommits.set([]);
        selectedCommitHash.set("");
        commitDetail.set(null);
        selectedCommitFile.set(null);
        diff.set(null);
      });
      return null;
    }

    lastRefreshMs = Date.now();
    batch(() => {
      isRefreshing.set(true);
      appError.set("");
    });
    try {
      const snap = await GitService.GetRepoSnapshot(repoPath);
      if (seq !== repoSeq) return null;

      const info = snap.info;
      const safeChanges = snap.changes ?? [];
      changesSnapshotVersion += 1;
      lastRefreshMs = Date.now();

      const currentKeys = new Set(safeChanges.map(changeFileKey));
      const curChange = selectedChange.peek();
      const nextChange =
        preserveSelection && curChange
          ? (safeChanges.find(
              (f) => changeFileKey(f) === changeFileKey(curChange)
            ) ??
            safeChanges[0] ??
            null)
          : (safeChanges[0] ?? null);

      batch(() => {
        repoInfo.set(info);
        changes.set(safeChanges);
        lastRefreshedAt.set(new Date());
        uncheckedKeys.update((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          for (const k of prev) {
            if (currentKeys.has(k)) next.add(k);
          }
          return next.size === prev.size ? prev : next;
        });
        selectedChange.set(nextChange);
      });

      const secondaryPromise = loadSecondaryRepoData(
        repoPath,
        info,
        query,
        preserveSelection,
        seq
      ).catch((err) => {
        if (seq === repoSeq) {
          appError.set(formatError(err));
        }
        return "";
      });

      let nextHash = "";
      if (activeTab.peek() === "history") {
        nextHash = await secondaryPromise;
        if (seq !== repoSeq) return null;
      }

      return { nextChange, nextHash };
    } catch (err) {
      if (seq !== repoSeq) return null;
      appError.set(formatError(err));
      return null;
    } finally {
      if (seq === repoSeq) {
        isRefreshing.set(false);
      }
    }
  };

  // Initial startup load using Go-prewarmed snapshot (single IPC round-trip).
  GitService.GetStartupSnapshot()
    .then((snap) => {
      if (ctx.signal.aborted) return;
      const cfg = snap.config;
      const savedViewMode: DiffViewMode =
        cfg.diffViewMode === "split" ? "split" : "unified";
      const savedIgnoreWhitespace = Boolean(cfg.ignoreWhitespace);

      const repoList = cfg.repos ?? [];
      const initialPath =
        snap.activeRepo ||
        cfg.activeRepo ||
        (repoList.length > 0 ? repoList[0].path : "");

      if (initialPath && snap.repoInfo) {
        const seq = ++repoSeq;
        const safeChanges = snap.changes ?? [];
        const firstChange = safeChanges[0] ?? null;

        skipNextRepoLoadPath = initialPath;
        lastLoadedCommitFilter = "";
        changesSnapshotVersion += 1;
        lastRefreshMs = Date.now();

        batch(() => {
          viewMode.set(savedViewMode);
          ignoreWhitespace.set(savedIgnoreWhitespace);
          repos.set(repoList);
          if (snap.error) appError.set(snap.error);
          repoInfo.set(snap.repoInfo!);
          changes.set(safeChanges);
          selectedChange.set(firstChange);
          lastRefreshedAt.set(new Date());

          if (snap.firstDiff && snap.firstDiffKey && firstChange) {
            const wsFlag = savedIgnoreWhitespace ? "w" : "";
            skipNextDiffKey = `${initialPath}\0${snap.firstDiffKey}\0${wsFlag}\0`;
            diff.set(snap.firstDiff);
            diffError.set("");
            diffLoading.set(false);
          }

          activeRepoPath.set(initialPath);
        });

        loadSecondaryRepoData(initialPath, snap.repoInfo, "", false, seq).catch(
          (err) => {
            if (seq === repoSeq) {
              appError.set(formatError(err));
            }
          }
        );
      } else {
        batch(() => {
          viewMode.set(savedViewMode);
          ignoreWhitespace.set(savedIgnoreWhitespace);
          repos.set(repoList);
          if (snap.error) appError.set(snap.error);
          activeRepoPath.set(initialPath);
        });
      }

      if (typeof performance !== "undefined" && performance.mark) {
        performance.mark("gitnap:startup-hydrated");
      }
    })
    .catch((err) => {
      if (ctx.signal.aborted) return;
      appError.set(formatError(err));
    });

  // Load repository when activeRepoPath changes.
  ctx.watch(
    activeRepoPath,
    (repoPath) => {
      if (!repoPath) return;
      if (skipNextRepoLoadPath === repoPath) {
        skipNextRepoLoadPath = "";
        return;
      }
      void loadRepositoryData(repoPath, "", false);
    },
    { immediate: false }
  );

  // Reload commit list only when debouncedCommitFilter actually changes.
  ctx.watch(
    () => ({ repo: activeRepoPath.get(), q: debouncedCommitFilter.get() }),
    ({ repo, q }) => {
      if (!repo) return;
      if (q === lastLoadedCommitFilter) return;
      lastLoadedCommitFilter = q;
      loadCommitsList(repo, q, false).catch((err) => {
        appError.set(formatError(err));
      });
    },
    { immediate: false }
  );

  // Fetch commit detail only when the History tab is active.
  ctx.watch(
    () => ({
      repo: activeRepoPath.get(),
      tab: activeTab.get(),
      hash: selectedCommitHash.get(),
    }),
    ({ repo, tab, hash }) => {
      if (tab !== "history") return;
      if (!repo || !hash) {
        batch(() => {
          commitDetail.set(null);
          selectedCommitFile.set(null);
        });
        return;
      }
      void loadCommitDetail(repo, hash);
    },
    { immediate: false }
  );

  // Fetch diff whenever active tab, selected file, whitespace option, or forceLoad changes.
  ctx.watch(
    () => ({
      repo: activeRepoPath.get(),
      tab: activeTab.get(),
      selChange: selectedChange.get(),
      selHash: selectedCommitHash.get(),
      selCommitFile: selectedCommitFile.get(),
      loadedHash: commitDetail.get()?.hash,
      hideWs: ignoreWhitespace.get(),
      force: forceLoadDiff.get(),
    }),
    ({ repo, tab, selChange, selHash, selCommitFile, loadedHash, hideWs, force }) => {
      if (!repo) return;
      if (tab === "changes") {
        if (selChange) {
          const key = `${repo}\0${changeFileKey(selChange)}\0${hideWs ? "w" : ""}\0${force ? "force" : ""}`;
          if (skipNextDiffKey === key) {
            skipNextDiffKey = "";
            return;
          }
        }
        void loadWorkingDiff(repo, selChange, hideWs, force);
      } else {
        if (!loadedHash || loadedHash !== selHash) {
          return;
        }
        void loadCommitDiff(repo, selHash, selCommitFile, hideWs, force);
      }
    },
    { immediate: false, equals: shallowEqual }
  );

  const handleRefresh = async () => {
    if (activityOpen.peek()) {
      activityRefreshToken.update((n) => n + 1);
      if (!activeRepoPath.peek()) return;
    }
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    // Invalidate cached commit details so external tag/ref updates show up on refresh.
    commitDetailCache.invalidatePrefix(`${repoPath}\0`);
    const result = await loadRepositoryData(
      repoPath,
      debouncedCommitFilter.peek(),
      true
    );
    if (!result) return;

    if (activeTab.peek() === "changes") {
      // loadRepositoryData already updated selectedChange to a fresh object
      // reference (triggering the diff watcher once) when nextChange !== null.
      if (!result.nextChange && (diff.peek() !== null || diffError.peek())) {
        await loadWorkingDiff(
          repoPath,
          null,
          ignoreWhitespace.peek(),
          forceLoadDiff.peek()
        );
      }
    } else if (result.nextHash) {
      const curFile = selectedCommitFile.peek();
      await loadCommitDetail(
        repoPath,
        result.nextHash,
        curFile ? commitFileKey(curFile) : undefined
      );
    }
  };

  const refreshWorktreeSnapshotOnly = async (repoPath: string) => {
    if (!repoPath || repoPath !== activeRepoPath.peek() || isRefreshing.peek()) {
      return;
    }
    const seq = repoSeq;
    try {
      const snap = await GitService.GetRepoSnapshot(repoPath);
      if (
        ctx.signal.aborted ||
        seq !== repoSeq ||
        repoPath !== activeRepoPath.peek()
      ) {
        return;
      }
      const info = snap.info;
      const safeChanges = snap.changes ?? [];
      changesSnapshotVersion += 1;
      lastRefreshMs = Date.now();

      const currentKeys = new Set(safeChanges.map(changeFileKey));
      const curChange = selectedChange.peek();
      const nextChange = curChange
        ? (safeChanges.find(
            (f) => changeFileKey(f) === changeFileKey(curChange)
          ) ??
          safeChanges[0] ??
          null)
        : (safeChanges[0] ?? null);

      batch(() => {
        repoInfo.set(info);
        changes.set(safeChanges);
        lastRefreshedAt.set(new Date());
        uncheckedKeys.update((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          for (const k of prev) {
            if (currentKeys.has(k)) next.add(k);
          }
          return next.size === prev.size ? prev : next;
        });
        selectedChange.set(nextChange);
      });
    } catch {
      // Ignore transient watcher refresh errors; manual/focus refresh remains available.
    }
  };

  const handleRepoWatcherEvent = async (
    repoPath: string,
    kind: "worktree" | "git"
  ) => {
    if (
      !repoPath ||
      repoPath !== activeRepoPath.peek() ||
      isCommitting.peek() ||
      syncAction.peek() !== null ||
      addModalOpen.peek() ||
      branchToDelete.peek() !== null
    ) {
      return;
    }
    if (kind === "git") {
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), true);
    } else {
      await refreshWorktreeSnapshotOnly(repoPath);
    }
  };

  // Subscribe to backend SSE watcher events for the active repository.
  ctx.watch(
    activeRepoPath,
    (repoPath, onCleanup) => {
      if (!repoPath) {
        sseConnected = false;
        return;
      }
      const unsub = GitService.SubscribeRepoEvents(
        repoPath,
        (ev) => {
          if (ctx.signal.aborted || ev.repo !== activeRepoPath.peek()) return;
          void handleRepoWatcherEvent(repoPath, ev.kind);
        },
        (connected) => {
          sseConnected = connected;
        }
      );
      onCleanup(() => {
        sseConnected = false;
        unsub();
      });
    },
    { immediate: true }
  );

  // Auto-refresh on window focus
  const onWindowFocus = () => {
    if (
      !activeRepoPath.peek() ||
      addModalOpen.peek() ||
      branchToDelete.peek() !== null ||
      isRefreshing.peek()
    ) {
      return;
    }
    const minIntervalMs = sseConnected ? 5000 : 2000;
    if (Date.now() - lastRefreshMs < minIntervalMs) return;
    void handleRefresh();
  };
  window.addEventListener("focus", onWindowFocus);
  ctx.defer(() => window.removeEventListener("focus", onWindowFocus));

  // Cmd+R / Ctrl+R refreshes Git data instead of reloading the webview
  const onWindowKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r") {
      e.preventDefault();
      void handleRefresh();
    }
  };
  window.addEventListener("keydown", onWindowKeyDown);
  ctx.defer(() => window.removeEventListener("keydown", onWindowKeyDown));

  const handleSwitchBranch = async (branch: string) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    appError.set("");
    try {
      const info = await GitService.SwitchBranch(repoPath, branch);
      repoInfo.set(info);
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), false);
    } catch (err) {
      appError.set(formatError(err));
    }
  };

  const handleCheckoutRemoteBranch = async (remoteBranch: string) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    appError.set("");
    try {
      const info = await GitService.CheckoutRemoteBranch(
        repoPath,
        remoteBranch
      );
      repoInfo.set(info);
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), false);
    } catch (err) {
      appError.set(formatError(err));
    }
  };

  const handleConfirmDeleteBranch = async (
    branchName: string,
    force: boolean
  ) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    await GitService.DeleteBranch(repoPath, branchName, force);
    await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), true);
  };

  const handleCopyCommitSha = (commit: CommitSummary) => {
    void navigator.clipboard?.writeText(commit.hash).catch(() => {});
  };

  const handleCopyCommitMessage = (commit: CommitSummary) => {
    void navigator.clipboard?.writeText(commit.subject).catch(() => {});
  };

  const handleCopyRelativePath = (filePath: string) => {
    void navigator.clipboard?.writeText(filePath).catch(() => {});
  };

  const handleCopyFullPath = (filePath: string) => {
    const repoPath = activeRepoPath.peek().replace(/\/+$/, "");
    const full = repoPath ? `${repoPath}/${filePath}` : filePath;
    void navigator.clipboard?.writeText(full).catch(() => {});
  };

  const handleRevealInFinder = (filePath: string) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    GitService.RevealFileInFinder(repoPath, filePath).catch((err) => {
      appError.set(formatError(err));
    });
  };

  const handleOpenInEditor = (filePath: string) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    GitService.OpenFileInEditor(repoPath, filePath).catch((err) => {
      appError.set(formatError(err));
    });
  };

  const handleIgnoreFile = async (filePath: string) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    appError.set("");
    try {
      const info = await GitService.IgnoreFile(repoPath, filePath);
      repoInfo.set(info);
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), true);
    } catch (err) {
      appError.set(formatError(err));
    }
  };

  const handleConfirmDiscard = async (targets: DiscardTarget[]) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath || targets.length === 0) return;
    const info = await GitService.DiscardChanges(repoPath, targets);
    repoInfo.set(info);
    const res = await loadRepositoryData(
      repoPath,
      debouncedCommitFilter.peek(),
      false
    );
    if (
      res &&
      activeTab.peek() === "changes" &&
      !res.nextChange &&
      (diff.peek() !== null || diffError.peek())
    ) {
      await loadWorkingDiff(repoPath, null, ignoreWhitespace.peek(), false);
    }
  };

  const handleToggleAmend = (next: boolean) => {
    amendMode.set(next);
    if (next && !commitSummary.peek().trim()) {
      const headCommit = commits.peek()[0];
      if (headCommit) {
        commitSummary.set(headCommit.subject);
      }
    }
  };

  const handleUndoLastCommit = async () => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath || isUndoing.peek()) return;
    batch(() => {
      isUndoing.set(true);
      appError.set("");
    });
    try {
      const res = await GitService.UndoLastCommit(repoPath);
      batch(() => {
        repoInfo.set(res.info);
        commitSummary.set(res.summary);
        commitDescription.set(res.description);
        amendMode.set(false);
        uncheckedKeys.set(new Set());
      });
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), false);
    } catch (err) {
      appError.set(formatError(err));
    } finally {
      isUndoing.set(false);
    }
  };

  const handleCreateTag = async (
    name: string,
    targetHash: string,
    message: string
  ) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    await GitService.CreateTag(repoPath, name, targetHash, message);
    commitDetailCache.delete(commitDetailKey(repoPath, targetHash));
    await loadCommitsList(repoPath, debouncedCommitFilter.peek(), true);
    if (selectedCommitHash.peek() === targetHash) {
      await loadCommitDetail(
        repoPath,
        targetHash,
        selectedCommitFileKey.peek()
      );
    }
  };

  const handleConfirmDeleteTag = async (
    tagName: string,
    commitHash: string
  ) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    await GitService.DeleteTag(repoPath, tagName);
    commitDetailCache.delete(commitDetailKey(repoPath, commitHash));
    await loadCommitsList(repoPath, debouncedCommitFilter.peek(), true);
    if (selectedCommitHash.peek() === commitHash) {
      await loadCommitDetail(
        repoPath,
        commitHash,
        selectedCommitFileKey.peek()
      );
    }
  };

  const handlePushTag = async (tagName: string) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath || pushingTag.peek()) return;
    batch(() => {
      pushingTag.set(tagName);
      appError.set("");
    });
    try {
      await GitService.PushTag(repoPath, tagName);
    } catch (err) {
      appError.set(formatError(err));
    } finally {
      pushingTag.set("");
    }
  };

  const handleCreateBranchFromCommit = async (
    branchName: string,
    startPoint: string
  ) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    const info = await GitService.CreateBranch(
      repoPath,
      branchName,
      startPoint
    );
    repoInfo.set(info);
    await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), false);
  };

  const handleRevertCommit = async (commit: CommitSummary) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath) return;
    appError.set("");
    try {
      const info = await GitService.RevertCommit(repoPath, commit.hash);
      repoInfo.set(info);
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), false);
    } catch (err) {
      appError.set(formatError(err));
      // Refresh repo state so any merge/revert conflict files appear in Changes.
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), true);
    }
  };

  const runSyncAction = async (
    action: Exclude<SyncAction, null>,
    fn: (path: string) => Promise<RepoInfo>
  ) => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath || syncAction.peek() !== null) return;
    batch(() => {
      syncAction.set(action);
      appError.set("");
    });
    try {
      const info = await fn(repoPath);
      commitDetailCache.invalidatePrefix(`${repoPath}\0`);
      repoInfo.set(info);
      await loadRepositoryData(repoPath, debouncedCommitFilter.peek(), true);
    } catch (err) {
      appError.set(formatError(err));
    } finally {
      syncAction.set(null);
    }
  };

  const handleFetch = () =>
    void runSyncAction("fetch", (p) => GitService.FetchRemote(p));
  const handlePull = () =>
    void runSyncAction("pull", (p) => GitService.PullBranch(p));
  const handlePush = () =>
    void runSyncAction("push", (p) => GitService.PushBranch(p));

  const handleToggleFileCheck = (key: string) => {
    uncheckedKeys.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleToggleAllCheck = () => {
    const list = changes.peek();
    uncheckedKeys.update((prev) => {
      const allSelected = list.every((f) => !prev.has(changeFileKey(f)));
      if (allSelected) {
        return new Set(list.map(changeFileKey));
      }
      return new Set();
    });
  };

  const handleCommit = async () => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath || isCommitting.peek()) return;
    const unchecked = uncheckedKeys.peek();
    const selectedPaths = changes
      .peek()
      .filter((f) => !unchecked.has(changeFileKey(f)))
      .map((f) => f.path);
    const summary = commitSummary.peek();
    const description = commitDescription.peek();
    const isAmend = amendMode.peek();
    if ((!isAmend && selectedPaths.length === 0) || !summary.trim()) return;

    batch(() => {
      isCommitting.set(true);
      appError.set("");
    });
    try {
      const info = isAmend
        ? await GitService.AmendCommit(
            repoPath,
            summary,
            description,
            selectedPaths
          )
        : await GitService.CommitChanges(
            repoPath,
            summary,
            description,
            selectedPaths
          );
      batch(() => {
        repoInfo.set(info);
        commitSummary.set("");
        commitDescription.set("");
        amendMode.set(false);
        uncheckedKeys.set(new Set());
      });
      const res = await loadRepositoryData(
        repoPath,
        debouncedCommitFilter.peek(),
        false
      );
      if (
        res &&
        activeTab.peek() === "changes" &&
        !res.nextChange &&
        (diff.peek() !== null || diffError.peek())
      ) {
        await loadWorkingDiff(
          repoPath,
          null,
          ignoreWhitespace.peek(),
          false
        );
      }
    } catch (err) {
      appError.set(formatError(err));
    } finally {
      isCommitting.set(false);
    }
  };

  const handleSelectRepo = async (repoPath: string) => {
    activityOpen.set(false);
    if (repoPath === activeRepoPath.peek()) return;
    appError.set("");
    try {
      await GitService.SetActiveRepo(repoPath);
    } catch (err) {
      appError.set(formatError(err));
    }
    batch(() => {
      changesFilter.set("");
      commitFilter.set("");
      debouncedCommitFilter.set("");
      selectedChange.set(null);
      uncheckedKeys.set(new Set());
      commitSummary.set("");
      commitDescription.set("");
      selectedCommitHash.set("");
      forceLoadDiff.set(false);
      activeRepoPath.set(repoPath);
    });
  };

  const handleAddRepo = async (repoPath: string) => {
    const info = await GitService.AddRepo(repoPath);
    const cfg = await GitService.ListRepos();
    const curActive = activeRepoPath.peek();
    batch(() => {
      repos.set(cfg.repos ?? []);
      repoInfo.set(info);
      changesFilter.set("");
      commitFilter.set("");
      debouncedCommitFilter.set("");
      selectedChange.set(null);
      uncheckedKeys.set(new Set());
      commitSummary.set("");
      commitDescription.set("");
      selectedCommitHash.set("");
      forceLoadDiff.set(false);
    });
    if (info.path === curActive) {
      await loadRepositoryData(info.path, "", false);
    } else {
      activeRepoPath.set(info.path);
    }
  };

  const handleRemoveRepo = async (repoPath: string) => {
    const repoPrefix = repoPath + String.fromCharCode(0);
    commitDetailCache.invalidatePrefix(repoPrefix);
    commitFileDiffCache.invalidatePrefix(repoPrefix);
    try {
      const cfg = await GitService.RemoveRepo(repoPath);
      const nextRepos = cfg.repos ?? [];
      batch(() => {
        repos.set(nextRepos);
        if (repoPath === activeRepoPath.peek()) {
          const nextActive = cfg.activeRepo || "";
          activeRepoPath.set(nextActive);
          if (!nextActive) {
            lastLoadedCommitFilter = null;
            repoInfo.set(null);
            branchList.set(null);
            changes.set([]);
            uncheckedKeys.set(new Set());
            commits.set([]);
            incomingCommits.set([]);
            selectedChange.set(null);
            selectedCommitHash.set("");
            commitDetail.set(null);
            selectedCommitFile.set(null);
            diff.set(null);
          }
        }
      });
    } catch (err) {
      appError.set(formatError(err));
    }
  };

  const handleLoadMoreCommits = async () => {
    const repoPath = activeRepoPath.peek();
    if (!repoPath || loadingMoreCommits.peek() || !hasMoreCommits.peek()) return;
    const seq = commitsSeq;
    loadingMoreCommits.set(true);
    try {
      const more = await GitService.GetCommits(
        repoPath,
        commits.peek().length,
        COMMIT_PAGE_SIZE,
        debouncedCommitFilter.peek()
      );
      if (seq !== commitsSeq) return;
      const safeMore = more ?? [];
      batch(() => {
        commits.update((prev) => {
          const existing = new Set(prev.map((c) => c.hash));
          const unique = safeMore.filter((c) => !existing.has(c.hash));
          return [...prev, ...unique];
        });
        hasMoreCommits.set(safeMore.length === COMMIT_PAGE_SIZE);
      });
    } catch (err) {
      appError.set(formatError(err));
    } finally {
      loadingMoreCommits.set(false);
    }
  };

  // Derived signals passed to child components
  const selectedChangeKey = computed(() => {
    const sc = selectedChange.get();
    return sc ? changeFileKey(sc) : "";
  });
  const currentBranch = computed(() => repoInfo.get()?.branch ?? "");
  const isDetached = computed(() => repoInfo.get()?.isDetached ?? false);
  const upstreamName = computed(() => repoInfo.get()?.sync?.upstream ?? "");
  const hasRemote = computed(() => Boolean(repoInfo.get()?.sync?.remote));
  const aheadCount = computed(() => repoInfo.get()?.sync?.ahead ?? 0);
  const hasCommits = computed(() => repoInfo.get()?.hasCommits ?? true);
  const undoableCommit = computed(() => {
    const info = repoInfo.get();
    const first = commits.get()[0];
    if (!info || !info.hasCommits || info.isDetached || !first) return null;
    const hasRem = Boolean(info.sync?.remote || info.sync?.hasUpstream);
    return !hasRem || first.unpushed ? first : null;
  });
  const selectedCommitFileKey = computed(() => {
    const scf = selectedCommitFile.get();
    return scf ? commitFileKey(scf) : "";
  });
  const changesScrollResetKey = computed(
    () => `${activeRepoPath.get()}:changes:${selectedChangeKey.get()}`
  );
  const changesEmptyTitle = computed(() =>
    changes.get().length === 0 ? "No local changes" : "No file selected"
  );
  const changesEmptyDesc = computed(() =>
    changes.get().length === 0
      ? "Your working tree and staging area match HEAD."
      : "Select a changed file on the left to inspect its diff."
  );
  const isDeleteBranchDefault = computed(() => {
    const b = branchToDelete.get();
    return Boolean(b) && b?.name === branchList.get()?.defaultBranch;
  });

  const viewState = computed<"activity" | "empty" | "workspace">(() => {
    if (activityOpen.get() && repos.get().length > 0) return "activity";
    if (!activeRepoPath.get()) return "empty";
    return "workspace";
  });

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
        activityOpen={activityOpen}
        onToggleActivity={() => activityOpen.update((prev) => !prev)}
        onSelectRepo={(p) => void handleSelectRepo(p)}
        onRemoveRepo={(p) => void handleRemoveRepo(p)}
        onOpenAddRepo={() => addModalOpen.set(true)}
        onRefresh={() => void handleRefresh()}
        onSwitchBranch={(b) => void handleSwitchBranch(b)}
        onRequestDeleteBranch={(b) => branchToDelete.set(b)}
        onOpenCreateBranch={(initialName) =>
          branchModalTarget.set({
            hash: "",
            shortHash: "",
            subject: "",
            initialName: initialName || "",
          })
        }
        onCheckoutRemoteBranch={(rb) => void handleCheckoutRemoteBranch(rb)}
        onFetch={handleFetch}
        onPull={handlePull}
        onPush={handlePush}
      />

      {() =>
        appError.get() ? (
          <div className="error-banner" role="alert">
            <span>{appError}</span>
            <button
              type="button"
              className="error-dismiss"
              onClick={() => appError.set("")}
            >
              Dismiss
            </button>
          </div>
        ) : null
      }

      {() => {
        const state = viewState.get();
        if (state === "activity") {
          return (
            <ContributionsView
              repos={repos}
              refreshToken={activityRefreshToken}
              onOpenRepoHistory={(repoPath) => {
                batch(() => {
                  activeTab.set("history");
                  activityOpen.set(false);
                });
                if (repoPath !== activeRepoPath.peek()) {
                  void handleSelectRepo(repoPath);
                }
              }}
              onOpenRepoCommit={(repoPath, hash) => {
                batch(() => {
                  activeTab.set("history");
                  activityOpen.set(false);
                  forceLoadDiff.set(false);
                });
                if (repoPath === activeRepoPath.peek()) {
                  batch(() => {
                    commitFilter.set("");
                    debouncedCommitFilter.set("");
                    selectedCommitFile.set(null);
                    diff.set(null);
                    diffError.set("");
                    selectedCommitHash.set(hash);
                  });
                } else {
                  pendingCommitHash = hash;
                  void handleSelectRepo(repoPath);
                }
              }}
            />
          );
        }

        if (state === "empty") {
          return (
            <div className="center-state">
              <FolderGit2 size={42} color="var(--text-muted)" />
              <h2 className="center-state-title">
                No Local Repository Selected
              </h2>
              <p className="center-state-desc">
                Add a local Git repository to inspect working tree changes,
                commit updates, manage branches, and sync with remotes.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => addModalOpen.set(true)}
              >
                <Plus size={14} />
                Add Local Repository
              </button>
            </div>
          );
        }

        return (
          <main className="workspace">
            <Sidebar
              width={sidebarWidth}
              activeTab={activeTab}
              onTabChange={(tab) => {
                batch(() => {
                  forceLoadDiff.set(false);
                  activeTab.set(tab);
                });
              }}
              changes={changes}
              changesFilter={changesFilter}
              onChangesFilterChange={(q) => changesFilter.set(q)}
              selectedChangeKey={selectedChangeKey}
              onSelectChange={(file) => {
                batch(() => {
                  forceLoadDiff.set(false);
                  selectedChange.set(file);
                });
              }}
              uncheckedKeys={uncheckedKeys}
              onToggleFileCheck={handleToggleFileCheck}
              onToggleAllCheck={handleToggleAllCheck}
              commitSummary={commitSummary}
              onCommitSummaryChange={(v) => commitSummary.set(v)}
              commitDescription={commitDescription}
              onCommitDescriptionChange={(v) => commitDescription.set(v)}
              onCommit={handleCommit}
              isCommitting={isCommitting}
              amendMode={amendMode}
              onToggleAmend={handleToggleAmend}
              undoableCommit={undoableCommit}
              isUndoing={isUndoing}
              onUndoLastCommit={() => void handleUndoLastCommit()}
              onRequestDiscardAll={() => {
                const list = changes.peek();
                if (list.length === 0) return;
                discardTargets.set(
                  list.map((f) => ({
                    path: f.path,
                    oldPath: f.oldPath,
                    status: f.status,
                  }))
                );
              }}
              currentBranch={currentBranch}
              isDetached={isDetached}
              commits={commits}
              incomingCommits={incomingCommits}
              upstreamName={upstreamName}
              aheadCount={aheadCount}
              commitFilter={commitFilter}
              onCommitFilterChange={(q) => commitFilter.set(q)}
              selectedCommitHash={selectedCommitHash}
              onSelectCommit={(hash) => {
                if (hash === selectedCommitHash.peek()) return;
                batch(() => {
                  forceLoadDiff.set(false);
                  selectedCommitFile.set(null);
                  diff.set(null);
                  diffError.set("");
                  selectedCommitHash.set(hash);
                });
              }}
              hasMoreCommits={hasMoreCommits}
              loadingMoreCommits={loadingMoreCommits}
              onLoadMoreCommits={() => void handleLoadMoreCommits()}
              hasCommits={hasCommits}
              onHistoryListEl={(el) => {
                historyListEl = el;
              }}
              onFocusCommitFiles={() =>
                commitFilesListEl?.focus({ preventScroll: true })
              }
              onCommitContextMenu={(commit, x, y) => {
                fileMenu.set(null);
                commitMenu.set({ commit, x, y });
              }}
              onFileContextMenu={(file, x, y) => {
                commitMenu.set(null);
                fileMenu.set({
                  path: file.path,
                  oldPath: file.oldPath,
                  status: file.status,
                  source: "changes",
                  x,
                  y,
                });
              }}
            />

            <div
              className="resize-handle"
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize (double-click to reset)"
              onMouseDown={(e) => {
                const maxSidebar = Math.max(
                  240,
                  Math.min(480, window.innerWidth - 460)
                );
                startResize(e, sidebarWidth.peek(), 200, maxSidebar, (w) =>
                  sidebarWidth.set(w)
                );
              }}
              onDblClick={() => sidebarWidth.set(DEFAULT_SIDEBAR_WIDTH)}
            />

            {() => {
              if (activeTab.get() === "changes") {
                return (
                  <div className="main-pane">
                    <DiffView
                      diff={diff}
                      loading={diffLoading}
                      error={diffError}
                      viewMode={viewMode}
                      ignoreWhitespace={ignoreWhitespace}
                      onChangeViewMode={handleChangeViewMode}
                      onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
                      onForceLoad={() => forceLoadDiff.set(true)}
                      scrollResetKey={changesScrollResetKey}
                      emptyTitle={changesEmptyTitle}
                      emptyDescription={changesEmptyDesc}
                    />
                  </div>
                );
              }
              return (
                <CommitDetailPane
                  detail={commitDetail}
                  detailLoading={detailLoading}
                  detailError={detailError}
                  filesPaneWidth={filesPaneWidth}
                  onStartResizeFilesPane={(e) => {
                    const maxFiles = Math.max(
                      220,
                      Math.min(
                        520,
                        window.innerWidth - sidebarWidth.peek() - 260
                      )
                    );
                    startResize(
                      e,
                      filesPaneWidth.peek(),
                      180,
                      maxFiles,
                      (w) => filesPaneWidth.set(w)
                    );
                  }}
                  onResetFilesPaneWidth={() =>
                    filesPaneWidth.set(DEFAULT_FILES_PANE_WIDTH)
                  }
                  selectedFileKey={selectedCommitFileKey}
                  onSelectFile={(file) => {
                    batch(() => {
                      forceLoadDiff.set(false);
                      selectedCommitFile.set(file);
                    });
                  }}
                  diff={diff}
                  diffLoading={diffLoading}
                  diffError={diffError}
                  viewMode={viewMode}
                  ignoreWhitespace={ignoreWhitespace}
                  onChangeViewMode={handleChangeViewMode}
                  onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
                  onForceLoad={() => forceLoadDiff.set(true)}
                  onFilesListEl={(el) => {
                    commitFilesListEl = el;
                  }}
                  onFocusCommitList={() =>
                    historyListEl?.focus({ preventScroll: true })
                  }
                  hasRemote={hasRemote}
                  pushingTag={pushingTag}
                  onRequestCreateTag={(target) => tagModalTarget.set(target)}
                  onRequestDeleteTag={(name, commitHash) =>
                    deleteTagTarget.set({ name, commitHash })
                  }
                  onPushTag={(tagName) => void handlePushTag(tagName)}
                  onFileContextMenu={(file, x, y) => {
                    commitMenu.set(null);
                    fileMenu.set({
                      path: file.path,
                      status: file.status,
                      source: "commit",
                      x,
                      y,
                    });
                  }}
                />
              );
            }}
          </main>
        );
      }}

      <AddRepoModal
        open={addModalOpen}
        onClose={() => addModalOpen.set(false)}
        onAdded={handleAddRepo}
      />

      <DeleteBranchModal
        branch={branchToDelete}
        isDefault={isDeleteBranchDefault}
        onClose={() => branchToDelete.set(null)}
        onConfirmDelete={handleConfirmDeleteBranch}
      />

      <CommitContextMenu
        menu={commitMenu}
        onClose={() => commitMenu.set(null)}
        onCopySha={handleCopyCommitSha}
        onCopyMessage={handleCopyCommitMessage}
        onCreateTag={(c) =>
          tagModalTarget.set({
            hash: c.hash,
            shortHash: c.shortHash,
            subject: c.subject,
          })
        }
        onCreateBranch={(c) =>
          branchModalTarget.set({
            hash: c.hash,
            shortHash: c.shortHash,
            subject: c.subject,
          })
        }
        onRevertCommit={(c) => void handleRevertCommit(c)}
      />

      <CreateTagModal
        target={tagModalTarget}
        onClose={() => tagModalTarget.set(null)}
        onCreateTag={handleCreateTag}
      />

      <CreateBranchModal
        target={branchModalTarget}
        currentBranch={currentBranch}
        onClose={() => branchModalTarget.set(null)}
        onCreateBranch={handleCreateBranchFromCommit}
      />

      <DeleteTagModal
        tag={deleteTagTarget}
        onClose={() => deleteTagTarget.set(null)}
        onConfirmDelete={handleConfirmDeleteTag}
      />

      <DiscardChangesModal
        targets={discardTargets}
        onClose={() => discardTargets.set(null)}
        onConfirmDiscard={handleConfirmDiscard}
      />

      <FileContextMenu
        menu={fileMenu}
        onClose={() => fileMenu.set(null)}
        onCopyRelativePath={handleCopyRelativePath}
        onCopyFullPath={handleCopyFullPath}
        onRevealInFinder={handleRevealInFinder}
        onOpenInEditor={handleOpenInEditor}
        onIgnoreFile={(p) => void handleIgnoreFile(p)}
        onDiscardFile={(f) =>
          discardTargets.set([
            { path: f.path, oldPath: f.oldPath, status: f.status },
          ])
        }
      />
    </div>
  );
}

export default App;
