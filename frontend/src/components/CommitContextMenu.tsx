import { type Context, type ReadonlySignal } from "underreact";
import type { CommitSummary } from "../../bindings/gitnap/internal/git/models";
import { Copy, GitBranch, RotateCcw, Tag } from "./Icons";

export interface CommitContextMenuState {
  commit: CommitSummary;
  x: number;
  y: number;
}

interface CommitContextMenuProps {
  menu: ReadonlySignal<CommitContextMenuState | null>;
  onClose: () => void;
  onCopySha: (commit: CommitSummary) => void;
  onCopyMessage: (commit: CommitSummary) => void;
  onCreateTag: (commit: CommitSummary) => void;
  onCreateBranch: (commit: CommitSummary) => void;
  onRevertCommit: (commit: CommitSummary) => void;
}

const MENU_WIDTH = 224;
const MENU_HEIGHT = 212;

export function CommitContextMenu(props: CommitContextMenuProps, ctx: Context) {
  ctx.watch(
    props.menu,
    (menu, onCleanup) => {
      if (!menu) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          props.onClose();
        }
      };
      const onDismiss = () => props.onClose();

      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("mousedown", onDismiss);
      window.addEventListener("resize", onDismiss);
      window.addEventListener("scroll", onDismiss, true);
      onCleanup(() => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("mousedown", onDismiss);
        window.removeEventListener("resize", onDismiss);
        window.removeEventListener("scroll", onDismiss, true);
      });
    },
    { immediate: true }
  );

  return (
    <>
      {() => {
        const state = props.menu.get();
        if (!state) return null;

        const maxX = Math.max(8, window.innerWidth - MENU_WIDTH - 8);
        const maxY = Math.max(8, window.innerHeight - MENU_HEIGHT - 8);
        const left = Math.max(8, Math.min(state.x, maxX));
        const top = Math.max(8, Math.min(state.y, maxY));
        const commit = state.commit;

        return (
          <div
            className="context-menu"
            role="menu"
            aria-label={`Actions for commit ${commit.shortHash}`}
            style={{ left: `${left}px`, top: `${top}px` }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                props.onClose();
                props.onCopySha(commit);
              }}
            >
              <Copy size={13} className="context-menu-icon" />
              <span>Copy SHA</span>
              <span className="context-menu-hint">{commit.shortHash}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                props.onClose();
                props.onCopyMessage(commit);
              }}
            >
              <Copy size={13} className="context-menu-icon" />
              <span>Copy Commit Message</span>
            </button>

            <div className="context-menu-sep" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                props.onClose();
                props.onCreateTag(commit);
              }}
            >
              <Tag size={13} className="context-menu-icon" />
              <span>Create Tag...</span>
            </button>

            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                props.onClose();
                props.onCreateBranch(commit);
              }}
            >
              <GitBranch size={13} className="context-menu-icon" />
              <span>Create Branch from Commit...</span>
            </button>

            <div className="context-menu-sep" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                props.onClose();
                props.onRevertCommit(commit);
              }}
            >
              <RotateCcw size={13} className="context-menu-icon" />
              <span>Revert Commit</span>
            </button>
          </div>
        );
      }}
    </>
  );
}
