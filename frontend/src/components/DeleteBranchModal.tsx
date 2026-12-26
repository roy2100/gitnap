import { signal, type Context, type ReadonlySignal } from "underreact";
import type { BranchInfo } from "../../bindings/gitnap/internal/git/models";
import { AlertTriangle, X } from "./Icons";

interface DeleteBranchModalProps {
  branch: ReadonlySignal<BranchInfo | null>;
  isDefault: ReadonlySignal<boolean>;
  onClose: () => void;
  onConfirmDelete: (branchName: string, force: boolean) => Promise<void>;
}

export function DeleteBranchModal(props: DeleteBranchModalProps, ctx: Context) {
  const submitting = signal(false);
  const error = signal("");
  const needsForce = signal(false);

  ctx.watch(
    props.branch,
    (branch, onCleanup) => {
      submitting.set(false);
      error.set("");
      needsForce.set(false);
      if (!branch) return;

      const handleKey = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !submitting.peek()) {
          props.onClose();
        }
      };
      window.addEventListener("keydown", handleKey);
      onCleanup(() => window.removeEventListener("keydown", handleKey));
    },
    { immediate: true }
  );

  const handleDelete = async (branchName: string, force: boolean) => {
    submitting.set(true);
    error.set("");
    try {
      await props.onConfirmDelete(branchName, force);
      props.onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!force && /not fully merged/i.test(msg)) {
        needsForce.set(true);
      }
      error.set(msg);
      submitting.set(false);
    }
  };

  return (
    <>
      {() => {
        const branch = props.branch.get();
        if (!branch) return null;

        return (
          <div
            className="modal-backdrop"
            onMouseDown={() => {
              if (!submitting.peek()) props.onClose();
            }}
          >
            <div
              className="modal-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-branch-title"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2 id="delete-branch-title" className="modal-title">
                  Delete Branch
                </h2>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close"
                  disabled={submitting}
                  onClick={props.onClose}
                >
                  <X size={15} />
                </button>
              </div>

              <div className="modal-body">
                <p className="modal-desc">
                  Are you sure you want to delete the local branch{" "}
                  <code className="inline-code">{branch.name}</code>?
                </p>
                {branch.lastActive && (
                  <p className="modal-subdesc">Last active {branch.lastActive}.</p>
                )}
                {() =>
                  props.isDefault.get() ? (
                    <div className="modal-warning">
                      <AlertTriangle size={14} style={{ flexShrink: "0" }} />
                      <span>This is the repository&apos;s default branch.</span>
                    </div>
                  ) : null
                }
                {() =>
                  needsForce.get() ? (
                    <div className="modal-warning">
                      <AlertTriangle size={14} style={{ flexShrink: "0" }} />
                      <span>
                        This branch contains unmerged commits. Force deleting will remove
                        the local branch reference permanently.
                      </span>
                    </div>
                  ) : null
                }
                {() =>
                  error.get() && !needsForce.get() ? (
                    <div className="modal-error">{error}</div>
                  ) : null
                }
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  disabled={submitting}
                  onClick={props.onClose}
                >
                  Cancel
                </button>
                {() =>
                  needsForce.get() ? (
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={submitting}
                      onClick={() => handleDelete(branch.name, true)}
                    >
                      {() => (submitting.get() ? "Deleting..." : "Force Delete")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={submitting}
                      onClick={() => handleDelete(branch.name, false)}
                    >
                      {() => (submitting.get() ? "Deleting..." : "Delete")}
                    </button>
                  )
                }
              </div>
            </div>
          </div>
        );
      }}
    </>
  );
}
