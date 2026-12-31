import { signal, type Context, type ReadonlySignal } from "underreact";
import { X } from "./Icons";

export interface CreateBranchTarget {
  hash: string;
  shortHash: string;
  subject: string;
  initialName?: string;
}

interface CreateBranchModalProps {
  target: ReadonlySignal<CreateBranchTarget | null>;
  currentBranch?: ReadonlySignal<string>;
  onClose: () => void;
  onCreateBranch: (branchName: string, startPoint: string) => Promise<void>;
}

export function CreateBranchModal(props: CreateBranchModalProps, ctx: Context) {
  const branchName = signal("");
  const submitting = signal(false);
  const error = signal("");
  const inputEl = signal<HTMLInputElement | null>(null);

  ctx.watch(
    props.target,
    (target, onCleanup) => {
      branchName.set(target?.initialName ?? "");
      submitting.set(false);
      error.set("");
      if (!target) return;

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

  ctx.watch(
    () => ({ target: props.target.get(), el: inputEl.get() }),
    ({ target, el }) => {
      if (target && el) {
        el.focus();
      }
    },
    { immediate: true, flush: "post" }
  );

  const handleSubmit = async (e: Event, startPoint: string) => {
    e.preventDefault();
    const name = branchName.peek().trim();
    if (!name || submitting.peek()) return;

    submitting.set(true);
    error.set("");
    try {
      await props.onCreateBranch(name, startPoint);
      props.onClose();
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
      submitting.set(false);
    }
  };

  return (
    <>
      {() => {
        const target = props.target.get();
        if (!target) return null;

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
              aria-labelledby="create-branch-title"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2 id="create-branch-title" className="modal-title">
                  Create Branch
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

              <form onSubmit={(e) => void handleSubmit(e, target.hash)}>
                <div className="modal-body">
                  <p className="modal-desc">
                    {target.hash ? (
                      <>
                        Create and switch to a new branch starting from{" "}
                        <code className="inline-code">{target.shortHash}</code>
                        {target.subject ? ` — ${target.subject}` : ""}.
                      </>
                    ) : (
                      <>
                        Create and switch to a new branch from{" "}
                        <code className="inline-code">
                          {() => props.currentBranch?.get() || "HEAD"}
                        </code>
                        .
                      </>
                    )}
                  </p>

                  <label className="modal-field-label" htmlFor="create-branch-name">
                    Branch name
                  </label>
                  <input
                    id="create-branch-name"
                    ref={(el) => inputEl.set(el)}
                    type="text"
                    className="text-input"
                    placeholder="e.g. feat/my-branch"
                    value={branchName}
                    disabled={submitting}
                    onInput={(e) =>
                      branchName.set((e.currentTarget as HTMLInputElement).value)
                    }
                  />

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
                    type="submit"
                    className="btn btn-primary"
                    disabled={() => submitting.get() || !branchName.get().trim()}
                  >
                    {() => (submitting.get() ? "Creating..." : "Create Branch")}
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
