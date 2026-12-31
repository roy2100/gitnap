import { For, computed, shallowEqual, signal, type Context, type ReadonlySignal } from "underreact";
import type {
  ChangedFile,
  CommitSummary,
} from "../../bindings/gitnap/internal/git/models";
import { createVirtualizer } from "../lib/virtualizer";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Search,
  Tag,
  Trash2,
  X,
} from "./Icons";
import { StatusBadge, splitPath } from "./StatusBadge";

export type SidebarTab = "changes" | "history";

interface SidebarProps {
  width: ReadonlySignal<number>;
  activeTab: ReadonlySignal<SidebarTab>;
  onTabChange: (tab: SidebarTab) => void;
  changes: ReadonlySignal<ChangedFile[]>;
  changesFilter: ReadonlySignal<string>;
  onChangesFilterChange: (q: string) => void;
  selectedChangeKey: ReadonlySignal<string>;
  onSelectChange: (file: ChangedFile) => void;
  uncheckedKeys: ReadonlySignal<Set<string>>;
  onToggleFileCheck: (key: string) => void;
  onToggleAllCheck: () => void;
  commitSummary: ReadonlySignal<string>;
  onCommitSummaryChange: (v: string) => void;
  commitDescription: ReadonlySignal<string>;
  onCommitDescriptionChange: (v: string) => void;
  onCommit: () => Promise<void> | void;
  isCommitting: ReadonlySignal<boolean>;
  amendMode?: ReadonlySignal<boolean>;
  onToggleAmend?: (next: boolean) => void;
  undoableCommit?: ReadonlySignal<CommitSummary | null>;
  isUndoing?: ReadonlySignal<boolean>;
  onUndoLastCommit?: () => void;
  onRequestDiscardAll?: () => void;
  currentBranch: ReadonlySignal<string>;
  isDetached: ReadonlySignal<boolean>;
  commits: ReadonlySignal<CommitSummary[]>;
  incomingCommits: ReadonlySignal<CommitSummary[]>;
  upstreamName: ReadonlySignal<string>;
  aheadCount: ReadonlySignal<number>;
  commitFilter: ReadonlySignal<string>;
  onCommitFilterChange: (q: string) => void;
  selectedCommitHash: ReadonlySignal<string>;
  onSelectCommit: (hash: string) => void;
  hasMoreCommits: ReadonlySignal<boolean>;
  loadingMoreCommits: ReadonlySignal<boolean>;
  onLoadMoreCommits: () => void;
  hasCommits: ReadonlySignal<boolean>;
  onHistoryListEl: (el: HTMLDivElement | null) => void;
  onFocusCommitFiles: () => void;
  onCommitContextMenu?: (commit: CommitSummary, x: number, y: number) => void;
  onFileContextMenu?: (
    file: { path: string; oldPath?: string; status: string },
    x: number,
    y: number
  ) => void;
}

export function changeFileKey(file: ChangedFile): string {
  return `${file.status}:${file.oldPath ?? ""}:${file.path}`;
}

export function Sidebar(props: SidebarProps, ctx: Context) {
  let changesListEl: HTMLDivElement | null = null;
  const masterCheckboxEl = signal<HTMLInputElement | null>(null);
  const historyListEl = signal<HTMLDivElement | null>(null);
  const incomingExpanded = signal(true);

  ctx.defer(() => {
    props.onHistoryListEl(null);
  });

  const filteredChanges = computed(() => {
    const q = props.changesFilter.get().trim().toLowerCase();
    const list = props.changes.get();
    if (!q) return list;
    return list.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(q))
    );
  });

  const hasFilteredChanges = computed(() => filteredChanges.get().length > 0);
  const changesEmptyMessage = computed(() =>
    props.changes.get().length === 0
      ? "No local changes"
      : "No files match your filter"
  );

  const selectedCount = computed(() => {
    const list = props.changes.get();
    const unchecked = props.uncheckedKeys.get();
    let count = 0;
    for (const f of list) {
      if (!unchecked.has(changeFileKey(f))) {
        count++;
      }
    }
    return count;
  });

  const allChecked = computed(() => {
    const len = props.changes.get().length;
    return len > 0 && selectedCount.get() === len;
  });

  const someChecked = computed(() => {
    const len = props.changes.get().length;
    const count = selectedCount.get();
    return count > 0 && count < len;
  });

  ctx.watch(
    () => ({ el: masterCheckboxEl.get(), indet: someChecked.get() }),
    ({ el, indet }) => {
      if (el) {
        el.indeterminate = indet;
      }
    },
    { immediate: true }
  );

  const canCommit = computed(() => {
    const hasSummary = props.commitSummary.get().trim().length > 0;
    const isAmend = Boolean(props.amendMode?.get());
    return (
      hasSummary &&
      (isAmend || selectedCount.get() > 0) &&
      !props.isCommitting.get()
    );
  });

  const commitButtonLabel = computed(() => {
    if (props.amendMode?.get()) {
      return "Amend Last Commit";
    }
    const branch = props.currentBranch.get();
    const detached = props.isDetached.get();
    return branch && !detached && branch !== "HEAD (unborn)"
      ? `Commit to ${branch}`
      : "Commit";
  });

  const rowVirtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>(
    () => ({
      count: props.commits.get().length,
      getScrollElement: () => historyListEl.get(),
      estimateSize: () => 56,
      overscan: 10,
    }),
    ctx
  );

  // Focus active list when switching tabs
  ctx.watch(
    props.activeTab,
    (tab) => {
      const target =
        tab === "changes" ? changesListEl : historyListEl.peek();
      target?.focus({ preventScroll: true });
    },
    { immediate: false, flush: "post" }
  );

  // Scroll selected commit into view when switching to History or jumping from Activity
  ctx.watch(
    () => ({
      tab: props.activeTab.get(),
      hash: props.selectedCommitHash.get(),
      commits: props.commits.get(),
    }),
    ({ tab, hash, commits }, onCleanup) => {
      if (tab !== "history" || !hash) return;
      const idx = commits.findIndex((c) => c.hash === hash);
      if (idx < 0) return;

      const raf = requestAnimationFrame(() => {
        const el = historyListEl.peek();
        if (!el) return;
        const viewTop = el.scrollTop;
        const viewBottom = viewTop + el.clientHeight;
        const item = rowVirtualizer.virtualItems
          .peek()
          .find((v) => v.index === idx);
        const isVisible =
          item !== undefined &&
          item.start >= viewTop &&
          item.end <= viewBottom;
        if (!isVisible) {
          rowVirtualizer.scrollToIndex(idx, { align: "center" });
        }
      });
      onCleanup(() => cancelAnimationFrame(raf));
    },
    { immediate: true }
  );

  // Infinite scroll for commits
  ctx.watch(
    () => ({
      tab: props.activeTab.get(),
      items: rowVirtualizer.virtualItems.get(),
      len: props.commits.get().length,
      hasMore: props.hasMoreCommits.get(),
      loading: props.loadingMoreCommits.get(),
    }),
    ({ tab, items, len, hasMore, loading }) => {
      if (tab !== "history" || !hasMore || loading) return;
      const last = items[items.length - 1];
      if (last && last.index >= len - 8) {
        props.onLoadMoreCommits();
      }
    },
    { immediate: false, equals: shallowEqual }
  );

  const handleChangesKeyDown = (e: KeyboardEvent) => {
    const list = filteredChanges.peek();
    if (list.length === 0) return;
    const selKey = props.selectedChangeKey.peek();
    const currentIdx = list.findIndex((f) => changeFileKey(f) === selKey);
    let nextIdx: number;
    switch (e.key) {
      case "ArrowDown":
        nextIdx =
          currentIdx < 0 ? 0 : Math.min(list.length - 1, currentIdx + 1);
        break;
      case "ArrowUp":
        nextIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1);
        break;
      case "Home":
        nextIdx = 0;
        break;
      case "End":
        nextIdx = list.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (nextIdx !== currentIdx) {
      props.onSelectChange(list[nextIdx]);
    }
    (changesListEl?.children[nextIdx] as HTMLElement | undefined)?.scrollIntoView({
      block: "nearest",
    });
  };

  const handleHistoryKeyDown = (e: KeyboardEvent) => {
    const list = props.commits.peek();
    if (list.length === 0) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      props.onFocusCommitFiles();
      return;
    }
    const selHash = props.selectedCommitHash.peek();
    const currentIdx = list.findIndex((c) => c.hash === selHash);
    let nextIdx: number;
    switch (e.key) {
      case "ArrowDown":
        nextIdx =
          currentIdx < 0 ? 0 : Math.min(list.length - 1, currentIdx + 1);
        break;
      case "ArrowUp":
        nextIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1);
        break;
      case "Home":
        nextIdx = 0;
        break;
      case "End":
        nextIdx = list.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (nextIdx !== currentIdx) {
      props.onSelectCommit(list[nextIdx].hash);
    }
    rowVirtualizer.scrollToIndex(nextIdx, { align: "auto" });
  };

  const handleCommitInputKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canCommit.peek()) {
      e.preventDefault();
      props.onCommit();
    }
  };

  return (
    <aside
      className="sidebar"
      style={() => ({ width: `${props.width.get()}px` })}
    >
      <div className="sidebar-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={() => props.activeTab.get() === "changes"}
          className={() =>
            `sidebar-tab${props.activeTab.get() === "changes" ? " active" : ""}`
          }
          onClick={() => props.onTabChange("changes")}
        >
          <span>Changes</span>
          {() => {
            const len = props.changes.get().length;
            return len > 0 ? <span className="tab-badge">{len}</span> : null;
          }}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={() => props.activeTab.get() === "history"}
          className={() =>
            `sidebar-tab${props.activeTab.get() === "history" ? " active" : ""}`
          }
          onClick={() => props.onTabChange("history")}
        >
          <span>History</span>
          {() => {
            const len = props.incomingCommits.get().length;
            if (len === 0) return null;
            return (
              <span
                className="tab-badge tab-badge-incoming"
                title={`${len} incoming commit${len === 1 ? "" : "s"}`}
              >
                ↓{len}
              </span>
            );
          }}
          {() => {
            const ahead = props.aheadCount.get();
            if (ahead <= 0) return null;
            return (
              <span
                className="tab-badge tab-badge-ahead"
                title={`${ahead} unpushed commit${ahead === 1 ? "" : "s"}`}
              >
                ↑{ahead}
              </span>
            );
          }}
        </button>
      </div>

      {() => {
        if (props.activeTab.get() === "changes") {
          historyListEl.set(null);
          props.onHistoryListEl(null);
          return (
            <>
              <div className="filter-box">
                <div className="filter-input-wrap">
                  <Search size={13} className="filter-icon" />
                  <input
                    type="text"
                    className="text-input with-icon"
                    placeholder="Filter changed files..."
                    value={props.changesFilter}
                    onInput={(e) =>
                      props.onChangesFilterChange(
                        (e.currentTarget as HTMLInputElement).value
                      )
                    }
                  />
                  {() =>
                    props.changesFilter.get() ? (
                      <button
                        type="button"
                        className="filter-clear"
                        aria-label="Clear filter"
                        onClick={() => props.onChangesFilterChange("")}
                      >
                        <X size={13} />
                      </button>
                    ) : null
                  }
                </div>
              </div>

              {() => {
                const len = props.changes.get().length;
                if (len === 0) {
                  masterCheckboxEl.set(null);
                  return null;
                }
                return (
                  <label className="changes-select-bar">
                    <span className="changes-select-left">
                      <input
                        ref={(el) => {
                          masterCheckboxEl.set(el);
                        }}
                        type="checkbox"
                        className="file-checkbox"
                        checked={allChecked}
                        onChange={props.onToggleAllCheck}
                      />
                      <span>Select all</span>
                    </span>
                    <span className="changes-select-right">
                      <span className="changes-select-count">
                        {selectedCount} / {len} files
                      </span>
                      {props.onRequestDiscardAll && (
                        <button
                          type="button"
                          className="changes-discard-all-btn"
                          title="Discard all local changes..."
                          aria-label="Discard all local changes"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            props.onRequestDiscardAll?.();
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </span>
                  </label>
                );
              }}

              <div
                ref={(el) => {
                  changesListEl = el;
                }}
                className="sidebar-list"
                role="listbox"
                tabIndex={0}
                onKeyDown={handleChangesKeyDown}
              >
                {() => {
                  if (!hasFilteredChanges.get()) {
                    return <div className="sidebar-empty">{changesEmptyMessage}</div>;
                  }
                  return (
                    <For each={filteredChanges} key={(f) => changeFileKey(f)}>
                      {(fileSig) => {
                        const file = fileSig.peek();
                        const key = changeFileKey(file);
                        const { dir, base } = splitPath(file.path);
                        const title =
                          file.oldPath && file.oldPath !== file.path
                            ? `${file.oldPath} → ${file.path}`
                            : file.path;

                        return (
                          <div
                            role="option"
                            aria-selected={() =>
                              key === props.selectedChangeKey.get()
                            }
                            className={() =>
                              `file-row file-row-selectable${
                                key === props.selectedChangeKey.get()
                                  ? " selected"
                                  : ""
                              }`
                            }
                            title={title}
                            onClick={() => {
                              changesListEl?.focus({ preventScroll: true });
                              props.onSelectChange(fileSig.peek());
                            }}
                            onContextMenu={(e) => {
                              if (!props.onFileContextMenu) return;
                              e.preventDefault();
                              const current = fileSig.peek();
                              props.onFileContextMenu(
                                {
                                  path: current.path,
                                  oldPath: current.oldPath,
                                  status: current.status,
                                },
                                e.clientX,
                                e.clientY
                              );
                            }}
                          >
                            <input
                              type="checkbox"
                              className="file-checkbox"
                              checked={() => !props.uncheckedKeys.get().has(key)}
                              aria-label={`Include ${file.path} in commit`}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => props.onToggleFileCheck(key)}
                            />
                            <div className="file-path-stack">
                              <span className="file-basename">{base}</span>
                              <span className="file-dir">
                                {dir ? dir.replace(/\/$/, "") : "/"}
                              </span>
                            </div>
                            {() =>
                              fileSig.get().staged ? (
                                <span
                                  className="staged-dot"
                                  title="Includes staged changes"
                                  aria-label="Staged"
                                />
                              ) : null
                            }
                            <StatusBadge status={() => fileSig.get().status} />
                          </div>
                        );
                      }}
                    </For>
                  );
                }}
              </div>

              <div className="commit-box-wrap">
                <form
                  className="commit-box"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (canCommit.peek()) props.onCommit();
                  }}
                >
                  <div className="commit-box-header">
                    <span className="commit-box-title">Commit</span>
                    <span className="commit-box-count">
                      {() => {
                        const n = selectedCount.get();
                        return `${n} ${n === 1 ? "file" : "files"}`;
                      }}
                    </span>
                  </div>
                  <input
                    type="text"
                    className="text-input commit-summary-input"
                    placeholder="Summary (required)"
                    value={props.commitSummary}
                    disabled={props.isCommitting}
                    onInput={(e) =>
                      props.onCommitSummaryChange(
                        (e.currentTarget as HTMLInputElement).value
                      )
                    }
                    onKeyDown={handleCommitInputKeyDown}
                  />
                  <textarea
                    className="commit-desc-input"
                    rows={3}
                    placeholder="Add an optional extended description..."
                    value={props.commitDescription}
                    disabled={props.isCommitting}
                    onInput={(e) =>
                      props.onCommitDescriptionChange(
                        (e.currentTarget as HTMLTextAreaElement).value
                      )
                    }
                    onKeyDown={handleCommitInputKeyDown}
                  />
                  {() => {
                    if (
                      !props.onToggleAmend ||
                      !props.hasCommits.get() ||
                      props.isDetached.get()
                    ) {
                      return null;
                    }
                    return (
                      <label className="commit-amend-row">
                        <input
                          type="checkbox"
                          className="file-checkbox"
                          checked={() => Boolean(props.amendMode?.get())}
                          disabled={props.isCommitting}
                          onChange={(e) =>
                            props.onToggleAmend?.(
                              (e.currentTarget as HTMLInputElement).checked
                            )
                          }
                        />
                        <span>Amend last commit</span>
                      </label>
                    );
                  }}
                  <button
                    type="submit"
                    className="btn btn-primary commit-submit-btn"
                    disabled={() => !canCommit.get()}
                    title="Commit selected changes (Cmd+Enter)"
                  >
                    {() =>
                      props.isCommitting.get()
                        ? props.amendMode?.get()
                          ? "Amending..."
                          : "Committing..."
                        : commitButtonLabel.get()
                    }
                  </button>
                </form>

                {() => {
                  const undoCommit = props.undoableCommit?.get();
                  if (!undoCommit || !props.onUndoLastCommit) return null;
                  return (
                    <div className="undo-commit-bar">
                      <div className="undo-commit-info">
                        <span className="undo-commit-label">Committed</span>
                        <span
                          className="undo-commit-subject"
                          title={undoCommit.subject}
                        >
                          {undoCommit.subject}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn undo-commit-btn"
                        disabled={() => Boolean(props.isUndoing?.get())}
                        title="Undo last commit (keep changes staged)"
                        onClick={() => props.onUndoLastCommit?.()}
                      >
                        <RotateCcw size={11} />
                        <span>
                          {() => (props.isUndoing?.get() ? "Undoing..." : "Undo")}
                        </span>
                      </button>
                    </div>
                  );
                }}
              </div>
            </>
          );
        }

        // History tab
        changesListEl = null;
        masterCheckboxEl.set(null);
        return (
          <>
            <div className="filter-box">
              <div className="filter-input-wrap">
                <Search size={13} className="filter-icon" />
                <input
                  type="text"
                  className="text-input with-icon"
                  placeholder="Filter commits..."
                  value={props.commitFilter}
                  onInput={(e) =>
                    props.onCommitFilterChange(
                      (e.currentTarget as HTMLInputElement).value
                    )
                  }
                />
                {() =>
                  props.commitFilter.get() ? (
                    <button
                      type="button"
                      className="filter-clear"
                      aria-label="Clear filter"
                      onClick={() => props.onCommitFilterChange("")}
                    >
                      <X size={13} />
                    </button>
                  ) : null
                }
              </div>
            </div>

            {() => {
              const incoming = props.incomingCommits.get();
              if (incoming.length === 0) return null;
              const upstream = props.upstreamName.get();
              return (
                <div className="incoming-section">
                  <button
                    type="button"
                    className="incoming-header"
                    onClick={() => incomingExpanded.update((prev) => !prev)}
                    aria-expanded={incomingExpanded}
                  >
                    {() =>
                      incomingExpanded.get() ? (
                        <ChevronDown size={13} />
                      ) : (
                        <ChevronRight size={13} />
                      )
                    }
                    <ArrowDown size={12} className="incoming-header-icon" />
                    <span className="incoming-header-title">
                      Incoming{upstream ? ` (${upstream})` : ""}
                    </span>
                    <span className="tab-badge tab-badge-incoming">
                      {incoming.length}
                    </span>
                  </button>

                  {() => {
                    if (!incomingExpanded.get()) return null;
                    return (
                      <div
                        className="incoming-list"
                        role="listbox"
                        aria-label="Incoming commits"
                      >
                        {incoming.map((commit) => (
                          <div
                            role="option"
                            aria-selected={() =>
                              commit.hash === props.selectedCommitHash.get()
                            }
                            className={() =>
                              `incoming-row${
                                commit.hash === props.selectedCommitHash.get()
                                  ? " selected"
                                  : ""
                              }`
                            }
                            onClick={() => props.onSelectCommit(commit.hash)}
                          >
                            <div className="commit-row-top">
                              <span
                                className="commit-subject"
                                title={commit.subject}
                              >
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
                        ))}
                      </div>
                    );
                  }}
                </div>
              );
            }}

            <div
              ref={(el) => {
                historyListEl.set(el);
                props.onHistoryListEl(el);
              }}
              className="sidebar-list"
              role="listbox"
              tabIndex={0}
              onKeyDown={handleHistoryKeyDown}
            >
              {() => {
                const commits = props.commits.get();
                if (commits.length === 0) {
                  const emptyMsg = !props.hasCommits.get()
                    ? "This repository has no commits yet"
                    : props.commitFilter.get()
                      ? "No matching commits"
                      : "No commits found";
                  return <div className="sidebar-empty">{emptyMsg}</div>;
                }
                return (
                  <div
                    style={() => ({
                      height: `${rowVirtualizer.totalSize.get()}px`,
                      width: "100%",
                      position: "relative",
                    })}
                  >
                    <For
                      each={rowVirtualizer.virtualItems}
                      key={(v) => {
                        const c = props.commits.peek()[v.index];
                        return c ? c.hash : v.index;
                      }}
                    >
                      {(vItem) => {
                        const commit = props.commits.peek()[vItem.peek().index];
                        if (!commit) return null;
                        return (
                          <div
                            role="option"
                            aria-selected={() =>
                              commit.hash === props.selectedCommitHash.get()
                            }
                            className={() =>
                              `commit-row${
                                commit.hash === props.selectedCommitHash.get()
                                  ? " selected"
                                  : ""
                              }`
                            }
                            style={() => {
                              const vr = vItem.get();
                              return {
                                height: `${vr.size}px`,
                                transform: `translateY(${vr.start}px)`,
                              };
                            }}
                            onClick={() => {
                              historyListEl
                                .peek()
                                ?.focus({ preventScroll: true });
                              props.onSelectCommit(commit.hash);
                            }}
                            onContextMenu={(e) => {
                              if (!props.onCommitContextMenu) return;
                              e.preventDefault();
                              props.onCommitContextMenu(commit, e.clientX, e.clientY);
                            }}
                          >
                            <div className="commit-row-top">
                              <span
                                className="commit-subject"
                                title={commit.subject}
                              >
                                {commit.subject || "(no commit message)"}
                              </span>
                              <div className="commit-row-badges">
                                {commit.tags && commit.tags.length > 0 && (
                                  <span
                                    className="commit-tag-badge"
                                    title={commit.tags.join(", ")}
                                  >
                                    <Tag size={10} />
                                    <span className="commit-tag-badge-name">
                                      {commit.tags[0]}
                                    </span>
                                    {commit.tags.length > 1 && (
                                      <span className="commit-tag-badge-more">
                                        +{commit.tags.length - 1}
                                      </span>
                                    )}
                                  </span>
                                )}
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
                            </div>
                            <div className="commit-meta">
                              {commit.author} · {commit.relativeDate}
                            </div>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                );
              }}
            </div>
          </>
        );
      }}
    </aside>
  );
}
