import { type Context, type ReadonlySignal } from "underreact";
import { Copy, FileCode2, FolderOpen, Plus, Trash2 } from "./Icons";

export interface FileContextMenuState {
  path: string;
  oldPath?: string;
  status?: string;
  source: "changes" | "commit";
  x: number;
  y: number;
}

interface FileContextMenuProps {
  menu: ReadonlySignal<FileContextMenuState | null>;
  onClose: () => void;
  onCopyRelativePath: (filePath: string) => void;
  onCopyFullPath: (filePath: string) => void;
  onRevealInFinder: (filePath: string) => void;
  onOpenInEditor: (filePath: string) => void;
  onIgnoreFile?: (filePath: string) => void;
  onDiscardFile?: (file: { path: string; oldPath?: string; status: string }) => void;
}

const MENU_WIDTH = 216;
const MENU_HEIGHT = 240;

export function FileContextMenu(props: FileContextMenuProps, ctx: Context) {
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
        const filePath = state.path;
        const isChanges = state.source === "changes";
        const isUntracked = state.status === "?";
        const isDeleted = state.status === "D";

        return (
          <div
            className="context-menu"
            role="menu"
            aria-label={`Actions for ${filePath}`}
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
                props.onCopyRelativePath(filePath);
              }}
            >
              <Copy size={13} className="context-menu-icon" />
              <span>Copy Relative Path</span>
            </button>

            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                props.onClose();
                props.onCopyFullPath(filePath);
              }}
            >
              <Copy size={13} className="context-menu-icon" />
              <span>Copy Full Path</span>
            </button>

            {!isDeleted && (
              <>
                <div className="context-menu-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => {
                    props.onClose();
                    props.onRevealInFinder(filePath);
                  }}
                >
                  <FolderOpen size={13} className="context-menu-icon" />
                  <span>Reveal in Finder</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => {
                    props.onClose();
                    props.onOpenInEditor(filePath);
                  }}
                >
                  <FileCode2 size={13} className="context-menu-icon" />
                  <span>Open in VS Code</span>
                </button>
              </>
            )}

            {isChanges && (
              <>
                <div className="context-menu-sep" role="separator" />
                {isUntracked && props.onIgnoreFile && (
                  <button
                    type="button"
                    role="menuitem"
                    className="context-menu-item"
                    onClick={() => {
                      props.onClose();
                      props.onIgnoreFile?.(filePath);
                    }}
                  >
                    <Plus size={13} className="context-menu-icon" />
                    <span>Add to .gitignore</span>
                  </button>
                )}

                {props.onDiscardFile && (
                  <button
                    type="button"
                    role="menuitem"
                    className="context-menu-item context-menu-item-danger"
                    onClick={() => {
                      props.onClose();
                      props.onDiscardFile?.({
                        path: filePath,
                        oldPath: state.oldPath,
                        status: state.status ?? "M",
                      });
                    }}
                  >
                    <Trash2 size={13} className="context-menu-icon" />
                    <span>Discard Changes...</span>
                  </button>
                )}
              </>
            )}
          </div>
        );
      }}
    </>
  );
}
