import { signal, type Context, type ReadonlySignal } from "underreact";
import { GitService } from "../../bindings/gitnap";
import { X } from "./Icons";

interface AddRepoModalProps {
  open: ReadonlySignal<boolean>;
  onClose: () => void;
  onAdded: (repoPath: string) => Promise<void> | void;
}

export function AddRepoModal(props: AddRepoModalProps, ctx: Context) {
  const path = signal("");
  const error = signal("");
  const submitting = signal(false);
  let inputEl: HTMLInputElement | null = null;

  ctx.watch(
    props.open,
    (isOpen, onCleanup) => {
      if (!isOpen) {
        path.set("");
        error.set("");
        submitting.set(false);
        return;
      }
      const timer = window.setTimeout(() => inputEl?.focus(), 20);
      const handleKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          props.onClose();
        }
      };
      window.addEventListener("keydown", handleKey);
      onCleanup(() => {
        window.clearTimeout(timer);
        window.removeEventListener("keydown", handleKey);
      });
    },
    { immediate: true }
  );

  const handleBrowse = async () => {
    error.set("");
    try {
      const selected = await GitService.PickRepositoryFolder();
      if (selected) {
        path.set(selected);
      }
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = path.peek().trim();
    if (!trimmed) {
      error.set("Please enter or choose a local repository directory.");
      return;
    }
    submitting.set(true);
    error.set("");
    try {
      await props.onAdded(trimmed);
      props.onClose();
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
      submitting.set(false);
    }
  };

  return (
    <>
      {() => {
        if (!props.open.get()) return null;
        return (
          <div className="modal-backdrop" onMouseDown={props.onClose}>
            <div
              className="modal-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="add-repo-title"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2 id="add-repo-title" className="modal-title">
                  Add Local Repository
                </h2>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close"
                  onClick={props.onClose}
                >
                  <X size={15} />
                </button>
              </div>

              <form onSubmit={handleSubmit}>
                <div className="modal-body">
                  <label htmlFor="repo-path-input" className="modal-label">
                    Local Path
                  </label>
                  <div className="modal-path-row">
                    <input
                      ref={(el) => {
                        inputEl = el;
                      }}
                      id="repo-path-input"
                      type="text"
                      className="text-input"
                      placeholder="repository path"
                      value={path}
                      onInput={(e) => {
                        path.set((e.currentTarget as HTMLInputElement).value);
                        if (error.peek()) error.set("");
                      }}
                    />
                    <button type="button" className="btn" onClick={handleBrowse}>
                      Choose...
                    </button>
                  </div>
                  {() =>
                    error.get() ? (
                      <div className="modal-error">{error}</div>
                    ) : null
                  }
                </div>

                <div className="modal-footer">
                  <button type="button" className="btn" onClick={props.onClose}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={() => submitting.get() || !path.get().trim()}
                  >
                    {() => (submitting.get() ? "Adding..." : "Add Repository")}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      }}
    </>
  );
}
