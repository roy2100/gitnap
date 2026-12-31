import { signal, type Context, type ReadonlySignal } from "underreact";
import { X } from "./Icons";

export interface DeleteTagTarget {
  name: string;
  commitHash: string;
}

interface DeleteTagModalProps {
  tag: ReadonlySignal<DeleteTagTarget | null>;
  onClose: () => void;
  onConfirmDelete: (tagName: string, commitHash: string) => Promise<void>;
}

export function DeleteTagModal(props: DeleteTagModalProps, ctx: Context) {
  const submitting = signal(false);
  const error = signal("");

  ctx.watch(
    props.tag,
    (tag, onCleanup) => {
      submitting.set(false);
      error.set("");
      if (!tag) return;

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

  const handleDelete = async (tagName: string, commitHash: string) => {
    submitting.set(true);
    error.set("");
    try {
      await props.onConfirmDelete(tagName, commitHash);
      props.onClose();
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
      submitting.set(false);
    }
  };

  return (
    <>
      {() => {
        const tag = props.tag.get();
        if (!tag) return null;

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
              aria-labelledby="delete-tag-title"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2 id="delete-tag-title" className="modal-title">
                  Delete Tag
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
                  Are you sure you want to delete the local tag{" "}
                  <code className="inline-code">{tag.name}</code>?
                </p>
                <p className="modal-subdesc">
                  This removes the tag locally and does not delete it from any remote.
                </p>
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
                  onClick={() => void handleDelete(tag.name, tag.commitHash)}
                >
                  {() => (submitting.get() ? "Deleting..." : "Delete Tag")}
                </button>
              </div>
            </div>
          </div>
        );
      }}
    </>
  );
}
