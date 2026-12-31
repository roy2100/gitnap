import { signal, type Context, type ReadonlySignal } from "underreact";
import type { DiscardTarget } from "../../bindings/gitnap/internal/git/models";
import { AlertTriangle, X } from "./Icons";

interface DiscardChangesModalProps {
  targets: ReadonlySignal<DiscardTarget[] | null>;
  onClose: () => void;
  onConfirmDiscard: (targets: DiscardTarget[]) => Promise<void>;
}

export function DiscardChangesModal(props: DiscardChangesModalProps, ctx: Context) {
  const submitting = signal(false);
  const error = signal("");

  ctx.watch(
    props.targets,
    (targets, onCleanup) => {
      submitting.set(false);
      error.set("");
      if (!targets || targets.length === 0) return;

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

  const handleDiscard = async (targets: DiscardTarget[]) => {
    submitting.set(true);
    error.set("");
    try {
      await props.onConfirmDiscard(targets);
      props.onClose();
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
      submitting.set(false);
    }
  };

  return (
    <>
      {() => {
        const targets = props.targets.get();
        if (!targets || targets.length === 0) return null;

        const isSingle = targets.length === 1;
        const hasUntracked = targets.some(
          (t) => t.status === "?" || t.status === "A"
        );
        const preview = targets.slice(0, 5);
        const remaining = targets.length - preview.length;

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
              aria-labelledby="discard-changes-title"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2 id="discard-changes-title" className="modal-title">
                  {isSingle
                    ? "Discard Changes"
                    : `Discard ${targets.length} Changed Files`}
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
                {isSingle ? (
                  <p className="modal-desc">
                    Are you sure you want to discard all local changes to{" "}
                    <code className="inline-code">{targets[0].path}</code>?
                  </p>
                ) : (
                  <>
                    <p className="modal-desc">
                      Are you sure you want to discard all local changes across{" "}
                      <strong>{targets.length} files</strong>?
                    </p>
                    <ul className="discard-file-preview">
                      {preview.map((t) => (
                        <li>
                          <code className="inline-code">{t.path}</code>
                        </li>
                      ))}
                      {remaining > 0 && (
                        <li className="discard-file-more">
                          ...and {remaining} more file{remaining === 1 ? "" : "s"}
                        </li>
                      )}
                    </ul>
                  </>
                )}

                <div className="modal-warning">
                  <AlertTriangle size={14} style={{ flexShrink: "0" }} />
                  <span>
                    {hasUntracked
                      ? "Tracked modifications will be reverted to HEAD and cannot be undone. Untracked or newly added files will be moved to Trash."
                      : "Tracked modifications will be reverted to HEAD and cannot be undone."}
                  </span>
                </div>

                {() =>
                  error.get() ? <div className="modal-error">{error}</div> : null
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
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={submitting}
                  onClick={() => void handleDiscard(targets)}
                >
                  {() => (submitting.get() ? "Discarding..." : "Discard Changes")}
                </button>
              </div>
            </div>
          </div>
        );
      }}
    </>
  );
}
