import { computed, signal, type Context, type ReadonlySignal } from "underreact";
import type {
  BranchInfo,
  BranchList,
  RepoInfo,
} from "../../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../../bindings/gitnap/internal/store/models";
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
} from "./Icons";

export type SyncAction = "fetch" | "pull" | "push" | null;

interface TopBarProps {
  repos: ReadonlySignal<RepoEntry[]>;
  activeRepoPath: ReadonlySignal<string>;
  repoInfo: ReadonlySignal<RepoInfo | null>;
  branchList: ReadonlySignal<BranchList | null>;
  isRefreshing: ReadonlySignal<boolean>;
  syncAction: ReadonlySignal<SyncAction>;
  lastRefreshedAt: ReadonlySignal<Date | null>;
  activityOpen: ReadonlySignal<boolean>;
  onToggleActivity: () => void;
  onSelectRepo: (path: string) => void;
  onRemoveRepo: (path: string) => void;
  onOpenAddRepo: () => void;
  onRefresh: () => void;
  onSwitchBranch: (branch: string) => void;
  onRequestDeleteBranch: (branch: BranchInfo) => void;
  onOpenCreateBranch?: (initialName?: string) => void;
  onCheckoutRemoteBranch?: (remoteBranch: string) => void;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
}

function BranchRow(
  props: {
    branch: BranchInfo;
    onPick: () => void;
    onRequestDelete: () => void;
  },
  _ctx: Context
) {
  const { branch, onPick, onRequestDelete } = props;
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
          flexShrink: "0",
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

export function TopBar(props: TopBarProps, ctx: Context) {
  const menuOpen = signal(false);
  const filter = signal("");
  let containerEl: HTMLDivElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;

  const branchOpen = signal(false);
  const branchFilter = signal("");
  let branchContainerEl: HTMLDivElement | null = null;
  let branchSearchInputEl: HTMLInputElement | null = null;

  ctx.watch(
    menuOpen,
    (isOpen, onCleanup) => {
      if (!isOpen) {
        filter.set("");
        return;
      }
      searchInputEl?.focus();

      const handleMouseDown = (e: MouseEvent) => {
        if (containerEl && !containerEl.contains(e.target as Node)) {
          menuOpen.set(false);
        }
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          menuOpen.set(false);
        }
      };
      document.addEventListener("mousedown", handleMouseDown);
      document.addEventListener("keydown", handleKeyDown);
      onCleanup(() => {
        document.removeEventListener("mousedown", handleMouseDown);
        document.removeEventListener("keydown", handleKeyDown);
      });
    },
    { immediate: false, flush: "post" }
  );

  ctx.watch(
    branchOpen,
    (isOpen, onCleanup) => {
      if (!isOpen) {
        branchFilter.set("");
        return;
      }
      branchSearchInputEl?.focus();

      const handleMouseDown = (e: MouseEvent) => {
        if (branchContainerEl && !branchContainerEl.contains(e.target as Node)) {
          branchOpen.set(false);
        }
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          branchOpen.set(false);
        }
      };
      document.addEventListener("mousedown", handleMouseDown);
      document.addEventListener("keydown", handleKeyDown);
      onCleanup(() => {
        document.removeEventListener("mousedown", handleMouseDown);
        document.removeEventListener("keydown", handleKeyDown);
      });
    },
    { immediate: false, flush: "post" }
  );

  const filteredRepos = computed(() => {
    const q = filter.get().trim().toLowerCase();
    const list = props.repos.get();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)
    );
  });

  const allBranches = computed(() => props.branchList.get()?.branches ?? []);
  const allRemoteBranches = computed(
    () => props.branchList.get()?.remoteBranches ?? []
  );
  const filteredBranches = computed(() => {
    const q = branchFilter.get().trim().toLowerCase();
    const list = allBranches.get();
    if (!q) return list;
    return list.filter((b) => b.name.toLowerCase().includes(q));
  });
  const filteredRemoteBranches = computed(() => {
    const q = branchFilter.get().trim().toLowerCase();
    const list = allRemoteBranches.get();
    if (!q) return list;
    return list.filter((b) => b.name.toLowerCase().includes(q));
  });

  const repoDisplayName = computed(() => {
    const info = props.repoInfo.get();
    const activePath = props.activeRepoPath.get();
    const activeEntry = props.repos.get().find((r) => r.path === activePath);
    return info?.name || activeEntry?.name || "No Repository Selected";
  });

  const branchDisplay = computed(() => {
    const info = props.repoInfo.get();
    const activePath = props.activeRepoPath.get();
    return info?.branch || (activePath ? "Loading..." : "—");
  });

  const refreshTooltip = computed(() => {
    const dt = props.lastRefreshedAt.get();
    const sub = dt
      ? `Updated ${dt.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })}`
      : "Cmd+R";
    return `Refresh repository status and history (${sub})`;
  });

  const syncMeta = computed(() => {
    const info = props.repoInfo.get();
    const sync = info?.sync;
    const hasRemote = Boolean(sync && (sync.remote || sync.hasUpstream));
    const remoteName = sync?.remote || "origin";

    let syncTitle = `Fetch ${remoteName}`;
    let syncSub = sync?.upstream || remoteName;
    let syncTooltip = `Fetch updates from ${remoteName}`;
    let iconKind: "fetch" | "publish" | "pull" | "push" = "fetch";
    let syncHandler = props.onFetch;
    let showMiniFetch = false;

    if (sync && info) {
      if (!sync.hasUpstream && !info.isDetached && info.hasCommits) {
        syncTitle = "Publish branch";
        syncSub = `to ${remoteName}`;
        syncTooltip = `Publish ${info.branch} to ${remoteName}`;
        iconKind = "publish";
        syncHandler = props.onPush;
        showMiniFetch = Boolean(sync.remote);
      } else if (sync.behind > 0) {
        syncTitle = `Pull ${remoteName}`;
        syncSub = sync.upstream || remoteName;
        syncTooltip = `Pull ${sync.behind} incoming commit${sync.behind === 1 ? "" : "s"} from ${syncSub}`;
        iconKind = "pull";
        syncHandler = props.onPull;
        showMiniFetch = true;
      } else if (sync.ahead > 0) {
        syncTitle = `Push ${remoteName}`;
        syncSub = sync.upstream || remoteName;
        syncTooltip = `Push ${sync.ahead} local commit${sync.ahead === 1 ? "" : "s"} to ${syncSub}`;
        iconKind = "push";
        syncHandler = props.onPush;
        showMiniFetch = true;
      }
    }

    return {
      sync,
      hasRemote,
      remoteName,
      syncTitle,
      syncSub,
      syncTooltip,
      iconKind,
      syncHandler,
      showMiniFetch,
    };
  });

  return (
    <header className="topbar-shell">
      <div className="topbar">
        <div
          className="topbar-item"
          ref={(el) => {
            containerEl = el;
          }}
        >
          <button
            type="button"
            className="topbar-pill topbar-pill-repo"
            onClick={() => menuOpen.update((prev) => !prev)}
            title={() =>
              props.activeRepoPath.get() || "Select or add a local repository"
            }
          >
            <FolderGit2 size={15} className="topbar-icon" />
            <span className="topbar-value">{repoDisplayName}</span>
            <ChevronDown size={13} className="topbar-chevron" />
          </button>

          {() => {
            if (!menuOpen.get()) return null;
            return (
              <div className="repo-popover" role="dialog" aria-label="Repositories">
                <div className="repo-popover-search">
                  <input
                    ref={(el) => {
                      searchInputEl = el;
                    }}
                    type="text"
                    className="text-input"
                    placeholder="Filter repositories..."
                    value={filter}
                    onInput={(e) =>
                      filter.set((e.currentTarget as HTMLInputElement).value)
                    }
                  />
                </div>

                <div className="repo-popover-list">
                  {() => {
                    const list = filteredRepos.get();
                    const allRepos = props.repos.get();
                    const activePath = props.activeRepoPath.get();
                    if (list.length === 0) {
                      return (
                        <div
                          className="sidebar-empty"
                          style={{ padding: "16px 12px" }}
                        >
                          {allRepos.length === 0
                            ? "No repositories added yet"
                            : "No matching repositories"}
                        </div>
                      );
                    }
                    return list.map((repo) => {
                      const isActive = repo.path === activePath;
                      return (
                        <div
                          className={`repo-popover-item${isActive ? " active" : ""}`}
                          onClick={() => {
                            menuOpen.set(false);
                            props.onSelectRepo(repo.path);
                          }}
                        >
                          <Check
                            size={14}
                            style={{
                              visibility: isActive ? "visible" : "hidden",
                              color: "var(--accent)",
                              flexShrink: "0",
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
                              props.onRemoveRepo(repo.path);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    });
                  }}
                </div>

                <div className="repo-popover-footer">
                  <button
                    type="button"
                    className="repo-add-action"
                    onClick={() => {
                      menuOpen.set(false);
                      props.onOpenAddRepo();
                    }}
                  >
                    <Plus size={14} />
                    Add Local Repository...
                  </button>
                </div>
              </div>
            );
          }}
        </div>

        <div
          className="topbar-item"
          ref={(el) => {
            branchContainerEl = el;
          }}
        >
          <button
            type="button"
            className="topbar-pill topbar-pill-branch"
            title={branchDisplay}
            disabled={() => !props.activeRepoPath.get()}
            onClick={() => branchOpen.update((prev) => !prev)}
          >
            <GitBranch size={14} className="topbar-icon" />
            <span className="topbar-value">{branchDisplay}</span>
            <ChevronDown size={13} className="topbar-chevron" />
          </button>

          {() => {
            if (!branchOpen.get()) return null;
            return (
              <div
                className="repo-popover branch-popover"
                role="dialog"
                aria-label="Branches"
              >
                <div className="repo-popover-search branch-popover-search">
                  <input
                    ref={(el) => {
                      branchSearchInputEl = el;
                    }}
                    type="text"
                    className="text-input"
                    placeholder="Filter branches..."
                    value={branchFilter}
                    onInput={(e) =>
                      branchFilter.set((e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  {props.onOpenCreateBranch && (
                    <button
                      type="button"
                      className="btn branch-new-btn"
                      title="Create a new branch"
                      onClick={() => {
                        const initial = branchFilter.peek().trim();
                        branchOpen.set(false);
                        props.onOpenCreateBranch?.(initial);
                      }}
                    >
                      <Plus size={12} />
                      <span>New</span>
                    </button>
                  )}
                </div>

                <div className="repo-popover-list">
                  {() => {
                    const list = filteredBranches.get();
                    const remoteList = filteredRemoteBranches.get();
                    const all = allBranches.get();
                    const query = branchFilter.get().trim();
                    const hasExactLocal =
                      query !== "" && all.some((b) => b.name === query);

                    if (list.length === 0 && remoteList.length === 0) {
                      return (
                        <div className="branch-empty-wrap">
                          <div
                            className="sidebar-empty"
                            style={{ padding: "14px 12px" }}
                          >
                            {all.length === 0
                              ? "No branches yet"
                              : "No matching branches"}
                          </div>
                          {query && !hasExactLocal && props.onOpenCreateBranch && (
                            <button
                              type="button"
                              className="repo-popover-item branch-quick-create"
                              onClick={() => {
                                branchOpen.set(false);
                                props.onOpenCreateBranch?.(query);
                              }}
                            >
                              <Plus size={13} className="branch-quick-create-icon" />
                              <span>
                                Create branch <strong>{query}</strong>
                              </span>
                            </button>
                          )}
                        </div>
                      );
                    }
                    const defaultBranchName =
                      props.branchList.get()?.defaultBranch || "";
                    const defaultBranchEntry = list.find(
                      (b) => b.name === defaultBranchName
                    );
                    const otherBranches = list.filter(
                      (b) => b.name !== defaultBranchName
                    );
                    return (
                      <>
                        {defaultBranchEntry && (
                          <>
                            <div className="popover-section-label">
                              Default Branch
                            </div>
                            <BranchRow
                              branch={defaultBranchEntry}
                              onPick={() => {
                                branchOpen.set(false);
                                props.onSwitchBranch(defaultBranchEntry.name);
                              }}
                              onRequestDelete={() => {
                                branchOpen.set(false);
                                props.onRequestDeleteBranch(defaultBranchEntry);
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
                                branch={b}
                                onPick={() => {
                                  branchOpen.set(false);
                                  props.onSwitchBranch(b.name);
                                }}
                                onRequestDelete={() => {
                                  branchOpen.set(false);
                                  props.onRequestDeleteBranch(b);
                                }}
                              />
                            ))}
                          </>
                        )}
                        {remoteList.length > 0 && props.onCheckoutRemoteBranch && (
                          <>
                            <div className="popover-section-label">
                              Remote Branches
                            </div>
                            {remoteList.map((rb) => (
                              <div
                                className="repo-popover-item"
                                title={`Checkout remote branch ${rb.name}`}
                                onClick={() => {
                                  branchOpen.set(false);
                                  props.onCheckoutRemoteBranch?.(rb.name);
                                }}
                              >
                                <GitBranch
                                  size={13}
                                  style={{
                                    color: "var(--text-muted)",
                                    flexShrink: "0",
                                  }}
                                />
                                <div className="repo-popover-info">
                                  <span className="repo-popover-name">
                                    {rb.name}
                                  </span>
                                </div>
                                {rb.lastActive && (
                                  <span
                                    className="branch-last-active"
                                    title={rb.lastActive}
                                  >
                                    {rb.lastActive}
                                  </span>
                                )}
                              </div>
                            ))}
                          </>
                        )}
                      </>
                    );
                  }}
                </div>
              </div>
            );
          }}
        </div>

        <div className="topbar-spacer" />

        <div className="topbar-item">
          <button
            type="button"
            className={() =>
              `topbar-pill topbar-pill-activity${props.activityOpen.get() ? " active" : ""}`
            }
            onClick={props.onToggleActivity}
            disabled={() => props.repos.get().length === 0}
            aria-pressed={props.activityOpen}
            title={() =>
              props.activityOpen.get()
                ? "Return to repository workspace"
                : "View contribution activity across local repositories"
            }
          >
            <BarChart3 size={14} className="topbar-icon" />
            <span className="topbar-value">Activity</span>
          </button>
        </div>

        <div className="topbar-divider" aria-hidden="true" />

        {() => {
          const activePath = props.activeRepoPath.get();
          const meta = syncMeta.get();
          if (!activePath || !meta.hasRemote) return null;
          const {
            sync,
            remoteName,
            syncTitle,
            syncSub,
            syncTooltip,
            iconKind,
            syncHandler,
            showMiniFetch,
          } = meta;

          const SyncIcon =
            iconKind === "publish"
              ? UploadCloud
              : iconKind === "pull"
                ? ArrowDown
                : iconKind === "push"
                  ? ArrowUp
                  : ArrowDownUp;

          return (
            <div className="topbar-item">
              <div className="topbar-sync-group">
                <button
                  type="button"
                  className="topbar-sync-btn"
                  onClick={syncHandler}
                  disabled={() => props.syncAction.get() !== null}
                  title={`${syncTooltip} (${syncSub})`}
                >
                  <SyncIcon
                    size={14}
                    className={() =>
                      `topbar-icon${props.syncAction.get() !== null && !showMiniFetch ? " spin" : ""}`
                    }
                  />
                  <span className="topbar-value">
                    {() => {
                      const act = props.syncAction.get();
                      if (act === "pull") return "Pulling...";
                      if (act === "push") return "Pushing...";
                      if (act === "fetch" && !showMiniFetch) return "Fetching...";
                      return syncTitle;
                    }}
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
                    onClick={props.onFetch}
                    disabled={() => props.syncAction.get() !== null}
                    title={`Fetch ${remoteName}`}
                    aria-label={`Fetch ${remoteName}`}
                  >
                    <ArrowDownUp
                      size={13}
                      className={() =>
                        props.syncAction.get() === "fetch" ? "spin" : undefined
                      }
                    />
                  </button>
                )}
              </div>
            </div>
          );
        }}

        <div className="topbar-item">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={props.onRefresh}
            disabled={() =>
              (!props.activeRepoPath.get() && !props.activityOpen.get()) ||
              props.isRefreshing.get()
            }
            title={refreshTooltip}
            aria-label="Refresh repository"
          >
            <RefreshCw
              size={15}
              className={() => (props.isRefreshing.get() ? "spin" : undefined)}
            />
          </button>
        </div>
      </div>
    </header>
  );
}
