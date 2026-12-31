import { For, computed, shallowEqual, signal, type Context, type ReadonlySignal } from "underreact";
import type {
  CommitDetail,
  CommitFile,
  DiffResult,
} from "../../bindings/gitnap/internal/git/models";
import { createVirtualizer } from "../lib/virtualizer";
import type { CommitActionTarget } from "./CreateTagModal";
import { DiffView, type DiffViewMode } from "./DiffView";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GitCommitHorizontal,
  Plus,
  Tag,
  Upload,
  X,
} from "./Icons";
import { StatusBadge, splitPath } from "./StatusBadge";

interface CommitDetailPaneProps {
  detail: ReadonlySignal<CommitDetail | null>;
  detailLoading: ReadonlySignal<boolean>;
  detailError: ReadonlySignal<string>;
  filesPaneWidth: ReadonlySignal<number>;
  onStartResizeFilesPane: (e: MouseEvent) => void;
  onResetFilesPaneWidth: () => void;
  selectedFileKey: ReadonlySignal<string>;
  onSelectFile: (file: CommitFile) => void;
  diff: ReadonlySignal<DiffResult | null>;
  diffLoading: ReadonlySignal<boolean>;
  diffError: ReadonlySignal<string>;
  viewMode: ReadonlySignal<DiffViewMode>;
  ignoreWhitespace: ReadonlySignal<boolean>;
  onChangeViewMode: (mode: DiffViewMode) => void;
  onToggleIgnoreWhitespace: () => void;
  onForceLoad: () => void;
  onFilesListEl: (el: HTMLDivElement | null) => void;
  onFocusCommitList: () => void;
  hasRemote?: ReadonlySignal<boolean>;
  pushingTag?: ReadonlySignal<string>;
  onRequestCreateTag?: (target: CommitActionTarget) => void;
  onRequestDeleteTag?: (tagName: string, commitHash: string) => void;
  onPushTag?: (tagName: string) => void;
  onFileContextMenu?: (
    file: { path: string; status: string },
    x: number,
    y: number
  ) => void;
}

export function commitFileKey(file: CommitFile): string {
  return `${file.status}:${file.oldPath ?? ""}:${file.path}`;
}

function authorHue(name: string): number {
  let h = 0;
  for (const ch of name) {
    h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  }
  return h;
}

function authorInitials(name: string): string {
  const parts = name.split(/[\s,_-]+/).filter(Boolean).slice(0, 2);
  const text = parts.map((p) => p[0] ?? "").join("").toUpperCase();
  return text || "?";
}

export function CommitDetailPane(props: CommitDetailPaneProps, ctx: Context) {
  const bodyExpanded = signal(false);
  const bodyOverflowing = signal(false);
  const copied = signal(false);
  const bodyEl = signal<HTMLDivElement | null>(null);
  const filesListEl = signal<HTMLDivElement | null>(null);
  let copyTimer: number | null = null;

  ctx.defer(() => {
    if (copyTimer !== null) {
      window.clearTimeout(copyTimer);
      copyTimer = null;
    }
    props.onFilesListEl(null);
  });

  const filesList = computed(() => props.detail.get()?.files ?? []);

  const filesVirtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>(
    () => ({
      count: filesList.get().length,
      getScrollElement: () => filesListEl.get(),
      estimateSize: () => 48,
      overscan: 20,
    }),
    ctx
  );

  const trimmedBody = computed(() => props.detail.get()?.body?.trim() ?? "");

  // Reset expand/copy/scroll state when commit changes
  ctx.watch(
    () => props.detail.get()?.hash ?? "",
    () => {
      bodyExpanded.set(false);
      bodyOverflowing.set(false);
      copied.set(false);
      if (copyTimer !== null) {
        window.clearTimeout(copyTimer);
        copyTimer = null;
      }
      filesVirtualizer.resetScroll();
    },
    { immediate: false }
  );

  // Measure body overflow for Show more / Show less toggle
  ctx.watch(
    () => ({
      hash: props.detail.get()?.hash ?? "",
      body: trimmedBody.get(),
      expanded: bodyExpanded.get(),
      el: bodyEl.get(),
    }),
    ({ body, expanded, el }, onCleanup) => {
      if (!body || expanded || !el) return;

      const measure = () => {
        bodyOverflowing.set(el.scrollHeight > el.clientHeight + 1);
      };
      measure();

      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      onCleanup(() => ro.disconnect());
    },
    { immediate: true, flush: "post", equals: shallowEqual }
  );

  const handleCopyHash = async () => {
    const detail = props.detail.peek();
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.hash);
      copied.set(true);
      if (copyTimer !== null) {
        window.clearTimeout(copyTimer);
      }
      copyTimer = window.setTimeout(() => {
        copied.set(false);
        copyTimer = null;
      }, 1500);
    } catch {
      // Clipboard API unavailable; ignore gracefully.
    }
  };

  const handleFilesKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      props.onFocusCommitList();
      return;
    }
    const files = filesList.peek();
    if (files.length === 0) return;
    const selectedKey = props.selectedFileKey.peek();
    const cur = files.findIndex((f) => commitFileKey(f) === selectedKey);
    let next: number;
    switch (e.key) {
      case "ArrowDown":
        next = cur < 0 ? 0 : Math.min(files.length - 1, cur + 1);
        break;
      case "ArrowUp":
        next = cur < 0 ? 0 : Math.max(0, cur - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = files.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (next !== cur) {
      props.onSelectFile(files[next]);
    }
    filesVirtualizer.scrollToIndex(next, { align: "auto" });
  };

  const scrollResetKey = computed(
    () => `${props.detail.get()?.hash ?? ""}:${props.selectedFileKey.get()}`
  );

  return (
    <div className="main-pane">
      {() => {
        const err = props.detailError.get();
        if (err) {
          filesListEl.set(null);
          props.onFilesListEl(null);
          return (
            <div className="center-state">
              <h3 className="center-state-title">Failed to load commit</h3>
              <p className="center-state-desc">{err}</p>
            </div>
          );
        }

        const detail = props.detail.get();
        if (props.detailLoading.get() && !detail) {
          filesListEl.set(null);
          props.onFilesListEl(null);
          return (
            <div className="center-state">
              <p className="center-state-desc">Loading commit details...</p>
            </div>
          );
        }

        if (!detail) {
          filesListEl.set(null);
          props.onFilesListEl(null);
          return (
            <div className="center-state">
              <GitCommitHorizontal size={28} color="var(--text-muted)" />
              <h3 className="center-state-title">No commit selected</h3>
              <p className="center-state-desc">
                Select a commit from History to inspect its changed files and
                diffs.
              </p>
            </div>
          );
        }

        const files = detail.files ?? [];
        const fileCountLabel =
          files.length === 1
            ? "1 changed file"
            : `${files.length} changed files`;
        const formattedDate = detail.dateISO
          ? new Date(detail.dateISO).toLocaleString()
          : "";
        const body = detail.body?.trim() ?? "";

        return (
          <>
            <div className="commit-header">
              <div className="commit-header-top">
                <h2 className="commit-header-title">
                  {detail.subject || "(no commit message)"}
                </h2>
                {props.onRequestCreateTag && (
                  <button
                    type="button"
                    className="commit-add-tag-btn"
                    title="Create tag on this commit"
                    onClick={() =>
                      props.onRequestCreateTag?.({
                        hash: detail.hash,
                        shortHash: detail.shortHash,
                        subject: detail.subject,
                      })
                    }
                  >
                    <Plus size={11} />
                    <span>Tag</span>
                  </button>
                )}
              </div>

              {detail.tags && detail.tags.length > 0 && (
                <div className="commit-tags-row" aria-label="Commit tags">
                  {detail.tags.map((tag) => (
                    <span className="commit-tag-pill">
                      <Tag size={11} className="commit-tag-pill-icon" />
                      <span className="commit-tag-pill-name">{tag}</span>
                      {() => {
                        if (!props.onPushTag || !props.hasRemote?.get()) {
                          return null;
                        }
                        const isPushing = props.pushingTag?.get() === tag;
                        return (
                          <button
                            type="button"
                            className="commit-tag-action"
                            title={
                              isPushing
                                ? `Pushing tag ${tag}...`
                                : `Push tag ${tag} to remote`
                            }
                            aria-label={`Push tag ${tag}`}
                            disabled={isPushing}
                            onClick={() => props.onPushTag?.(tag)}
                          >
                            <Upload size={10} />
                          </button>
                        );
                      }}
                      {props.onRequestDeleteTag && (
                        <button
                          type="button"
                          className="commit-tag-action commit-tag-action-danger"
                          title={`Delete local tag ${tag}`}
                          aria-label={`Delete tag ${tag}`}
                          onClick={() =>
                            props.onRequestDeleteTag?.(tag, detail.hash)
                          }
                        >
                          <X size={10} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}

              {body && (
                <div className="commit-body-wrap">
                  <div
                    ref={(el) => {
                      bodyEl.set(el);
                    }}
                    className={() =>
                      `commit-body${bodyExpanded.get() ? " expanded" : " clamped"}`
                    }
                  >
                    {body}
                  </div>
                  {() => {
                    if (!bodyOverflowing.get() && !bodyExpanded.get()) {
                      return null;
                    }
                    const expanded = bodyExpanded.get();
                    return (
                      <button
                        type="button"
                        className="commit-body-toggle"
                        onClick={() => bodyExpanded.update((prev) => !prev)}
                      >
                        {expanded ? (
                          <>
                            Show less <ChevronUp size={12} />
                          </>
                        ) : (
                          <>
                            Show more <ChevronDown size={12} />
                          </>
                        )}
                      </button>
                    );
                  }}
                </div>
              )}

              <div className="commit-header-meta">
                <div className="commit-meta-left">
                  <span
                    className="commit-avatar"
                    title={
                      detail.email
                        ? `${detail.author} <${detail.email}>`
                        : detail.author
                    }
                    style={{
                      backgroundColor: `hsl(${authorHue(detail.author)} 45% 45%)`,
                    }}
                    aria-hidden="true"
                  >
                    {authorInitials(detail.author)}
                  </span>
                  <span className="commit-author" title={detail.email}>
                    {detail.author}
                  </span>
                  <span className="commit-meta-sep" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    className={() =>
                      `commit-hash-btn${copied.get() ? " copied" : ""}`
                    }
                    onClick={handleCopyHash}
                    title={() =>
                      copied.get()
                        ? "Copied full SHA"
                        : `Copy full SHA: ${detail.hash}`
                    }
                    aria-label={() =>
                      copied.get()
                        ? "Copied commit SHA"
                        : `Copy commit SHA ${detail.shortHash}`
                    }
                  >
                    <span>{detail.shortHash}</span>
                    {() =>
                      copied.get() ? (
                        <Check size={11} className="commit-hash-icon" />
                      ) : (
                        <Copy size={11} className="commit-hash-icon" />
                      )
                    }
                  </button>
                  {formattedDate && (
                    <>
                      <span className="commit-meta-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>{formattedDate}</span>
                    </>
                  )}
                </div>

                <div className="diff-stats">
                  <span className="stat-add">+{detail.additions}</span>
                  <span className="stat-del">-{detail.deletions}</span>
                </div>
              </div>
            </div>

            <div className="history-split">
              <div
                className="commit-files-pane"
                style={() => ({ width: `${props.filesPaneWidth.get()}px` })}
              >
                <div className="pane-subheader">
                  <span>{fileCountLabel}</span>
                </div>

                <div
                  ref={(el) => {
                    filesListEl.set(el);
                    props.onFilesListEl(el);
                  }}
                  className="commit-files-list"
                  role="listbox"
                  tabIndex={0}
                  onKeyDown={handleFilesKeyDown}
                >
                  {files.length === 0 ? (
                    <div className="sidebar-empty">No changed files</div>
                  ) : (
                    <div
                      style={() => ({
                        height: `${filesVirtualizer.totalSize.get()}px`,
                        width: "100%",
                        position: "relative",
                      })}
                    >
                      <For
                        each={filesVirtualizer.virtualItems}
                        key={(v) => {
                          const f = files[v.index];
                          return f ? commitFileKey(f) : v.index;
                        }}
                      >
                        {(vItem) => {
                          const file = files[vItem.peek().index];
                          if (!file) return null;
                          const key = commitFileKey(file);
                          const { dir, base } = splitPath(file.path);
                          const statLabel = file.isBinary
                            ? "binary"
                            : `+${file.additions} -${file.deletions}`;
                          const title =
                            file.oldPath && file.oldPath !== file.path
                              ? `${file.oldPath} → ${file.path} (${statLabel})`
                              : `${file.path} (${statLabel})`;

                          return (
                            <div
                              role="option"
                              aria-selected={() =>
                                key === props.selectedFileKey.get()
                              }
                              className={() =>
                                `file-row file-row-selectable file-row-virtual${
                                  key === props.selectedFileKey.get()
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
                              title={title}
                              onClick={() => {
                                filesListEl.peek()?.focus({ preventScroll: true });
                                props.onSelectFile(file);
                              }}
                              onContextMenu={(e) => {
                                if (!props.onFileContextMenu) return;
                                e.preventDefault();
                                props.onFileContextMenu(
                                  { path: file.path, status: file.status },
                                  e.clientX,
                                  e.clientY
                                );
                              }}
                            >
                              <div className="file-path-stack">
                                <span className="file-basename">{base}</span>
                                <span className="file-dir">
                                  {dir ? dir.replace(/\/$/, "") : "/"}
                                </span>
                              </div>
                              <StatusBadge status={file.status} />
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  )}
                </div>
              </div>

              <div
                className="resize-handle"
                role="separator"
                aria-orientation="vertical"
                title="Drag to resize (double-click to reset)"
                onMouseDown={props.onStartResizeFilesPane}
                onDblClick={props.onResetFilesPaneWidth}
              />

              <DiffView
                diff={props.diff}
                loading={props.diffLoading}
                error={props.diffError}
                viewMode={props.viewMode}
                ignoreWhitespace={props.ignoreWhitespace}
                onChangeViewMode={props.onChangeViewMode}
                onToggleIgnoreWhitespace={props.onToggleIgnoreWhitespace}
                onForceLoad={props.onForceLoad}
                scrollResetKey={scrollResetKey}
                emptyTitle="No file selected"
                emptyDescription="Select a file from this commit to inspect its diff."
              />
            </div>
          </>
        );
      }}
    </div>
  );
}
