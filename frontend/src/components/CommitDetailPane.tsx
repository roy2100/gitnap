import { useEffect, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronDown, ChevronUp, Copy, GitCommitHorizontal } from "lucide-react";
import type {
  CommitDetail,
  CommitFile,
  DiffResult,
} from "../../bindings/mygit/internal/git/models";
import { DiffView, type DiffViewMode } from "./DiffView";
import { StatusBadge, splitPath } from "./StatusBadge";

interface CommitDetailPaneProps {
  detail: CommitDetail | null;
  detailLoading: boolean;
  detailError: string;
  filesPaneWidth: number;
  onStartResizeFilesPane: (e: React.MouseEvent) => void;
  onResetFilesPaneWidth: () => void;
  selectedFileKey: string;
  onSelectFile: (file: CommitFile) => void;
  diff: DiffResult | null;
  diffLoading: boolean;
  diffError: string;
  viewMode: DiffViewMode;
  ignoreWhitespace: boolean;
  onChangeViewMode: (mode: DiffViewMode) => void;
  onToggleIgnoreWhitespace: () => void;
  onForceLoad: () => void;
  filesListRef: React.RefObject<HTMLDivElement>;
  onFocusCommitList: () => void;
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

export function CommitDetailPane({
  detail,
  detailLoading,
  detailError,
  filesPaneWidth,
  onStartResizeFilesPane,
  onResetFilesPaneWidth,
  selectedFileKey,
  onSelectFile,
  diff,
  diffLoading,
  diffError,
  viewMode,
  ignoreWhitespace,
  onChangeViewMode,
  onToggleIgnoreWhitespace,
  onForceLoad,
  filesListRef,
  onFocusCommitList,
}: CommitDetailPaneProps) {
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  // Virtualized changed-files list (2-line file rows with comfortable padding).
  const filesVirtualizer = useVirtualizer({
    count: detail?.files?.length ?? 0,
    getScrollElement: () => filesListRef.current,
    estimateSize: () => 48,
    overscan: 20,
  });

  useEffect(() => {
    setBodyExpanded(false);
    setCopied(false);
    if (filesListRef.current) {
      filesListRef.current.scrollTop = 0;
    }
  }, [detail?.hash, filesListRef]);

  const handleCopyHash = async () => {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.hash);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable; ignore gracefully.
    }
  };

  if (detailError) {
    return (
      <div className="main-pane">
        <div className="center-state">
          <h3 className="center-state-title">Failed to load commit</h3>
          <p className="center-state-desc">{detailError}</p>
        </div>
      </div>
    );
  }

  if (detailLoading && !detail) {
    return (
      <div className="main-pane">
        <div className="center-state">
          <p className="center-state-desc">Loading commit details...</p>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="main-pane">
        <div className="center-state">
          <GitCommitHorizontal size={28} color="var(--text-muted)" />
          <h3 className="center-state-title">No commit selected</h3>
          <p className="center-state-desc">
            Select a commit from History to inspect its changed files and diffs.
          </p>
        </div>
      </div>
    );
  }

  const files = detail.files ?? [];
  const fileCountLabel =
    files.length === 1 ? "1 changed file" : `${files.length} changed files`;

  const formattedDate = detail.dateISO
    ? new Date(detail.dateISO).toLocaleString()
    : "";

  const handleFilesKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onFocusCommitList();
      return;
    }
    if (files.length === 0) return;
    const cur = files.findIndex((f) => commitFileKey(f) === selectedFileKey);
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
      onSelectFile(files[next]);
    }
    filesVirtualizer.scrollToIndex(next, { align: "auto" });
  };

  return (
    <div className="main-pane">
      <div className="commit-header">
        <div className="commit-header-top">
          <h2 className="commit-header-title">
            {detail.subject || "(no commit message)"}
          </h2>

          {detail.body && (
            <button
              type="button"
              className="commit-expand-btn"
              onClick={() => setBodyExpanded((prev) => !prev)}
            >
              {bodyExpanded ? (
                <>
                  <ChevronUp size={12} /> Hide body
                </>
              ) : (
                <>
                  <ChevronDown size={12} /> Show body
                </>
              )}
            </button>
          )}
        </div>

        {detail.body && bodyExpanded && (
          <pre className="commit-body">{detail.body}</pre>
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
            <button
              type="button"
              className="commit-hash-btn"
              onClick={handleCopyHash}
              title={`Copy full SHA: ${detail.hash}`}
            >
              <GitCommitHorizontal size={12} aria-hidden="true" />
              <span>{copied ? "Copied" : detail.shortHash}</span>
              {copied ? (
                <Check size={12} color="var(--success-fg)" />
              ) : (
                <Copy size={12} />
              )}
            </button>
            {formattedDate && <span>{formattedDate}</span>}
          </div>

          <div className="diff-stats">
            <span className="stat-add">+{detail.additions}</span>
            <span className="stat-del">-{detail.deletions}</span>
          </div>
        </div>
      </div>

      <div className="history-split">
        <div className="commit-files-pane" style={{ width: filesPaneWidth }}>
          <div className="pane-subheader">
            <span>{fileCountLabel}</span>
          </div>

          <div
            ref={filesListRef}
            className="commit-files-list"
            role="listbox"
            tabIndex={0}
            onKeyDown={handleFilesKeyDown}
          >
            {files.length === 0 ? (
              <div className="sidebar-empty">No changed files</div>
            ) : (
              <div
                style={{
                  height: `${filesVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {filesVirtualizer.getVirtualItems().map((virtualRow) => {
                  const file = files[virtualRow.index];
                  const key = commitFileKey(file);
                  const selected = key === selectedFileKey;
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
                      key={key}
                      role="option"
                      aria-selected={selected}
                      className={`file-row file-row-selectable file-row-virtual${selected ? " selected" : ""}`}
                      style={{
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      title={title}
                      onClick={() => {
                        filesListRef.current?.focus({ preventScroll: true });
                        onSelectFile(file);
                      }}
                    >
                      <div className="file-path-stack">
                        <span className="file-basename">{base}</span>
                        <span className="file-dir">{dir ? dir.replace(/\/$/, "") : "/"}</span>
                      </div>
                      <StatusBadge status={file.status} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div
          className="resize-handle"
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize (double-click to reset)"
          onMouseDown={onStartResizeFilesPane}
          onDoubleClick={onResetFilesPaneWidth}
        />

        <DiffView
          diff={diff}
          loading={diffLoading}
          error={diffError}
          viewMode={viewMode}
          ignoreWhitespace={ignoreWhitespace}
          onChangeViewMode={onChangeViewMode}
          onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
          onForceLoad={onForceLoad}
          scrollResetKey={`${detail?.hash ?? ""}:${selectedFileKey}`}
          emptyTitle="No file selected"
          emptyDescription="Select a file from this commit to inspect its diff."
        />
      </div>
    </div>
  );
}
