import { signal, type Context, type ReadonlySignal } from "underreact";
import { X } from "./Icons";

export interface CommitActionTarget {
  hash: string;
  shortHash: string;
  subject: string;
}

interface CreateTagModalProps {
  target: ReadonlySignal<CommitActionTarget | null>;
  onClose: () => void;
  onCreateTag: (name: string, targetHash: string, message: string) => Promise<void>;
}

export function CreateTagModal(props: CreateTagModalProps, ctx: Context) {
  const tagName = signal("");
  const tagMessage = signal("");
  const submitting = signal(false);
  const error = signal("");
  const inputEl = signal<HTMLInputElement | null>(null);

  ctx.watch(
    props.target,
    (target, onCleanup) => {
      tagName.set("");
      tagMessage.set("");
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

  const handleSubmit = async (e: Event, targetHash: string) => {
    e.preventDefault();
    const name = tagName.peek().trim();
    if (!name || submitting.peek()) return;

    submitting.set(true);
    error.set("");
    try {
      await props.onCreateTag(name, targetHash, tagMessage.peek().trim());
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
              aria-labelledby="create-tag-title"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2 id="create-tag-title" className="modal-title">
                  Create Tag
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
                    Tag commit <code className="inline-code">{target.shortHash}</code>
                    {target.subject ? ` — ${target.subject}` : ""}
                  </p>

                  <label className="modal-field-label" htmlFor="create-tag-name">
                    Tag name
                  </label>
                  <input
                    id="create-tag-name"
                    ref={(el) => inputEl.set(el)}
                    type="text"
                    className="text-input"
                    placeholder="e.g. v0.2.0"
                    value={tagName}
                    disabled={submitting}
                    onInput={(e) =>
                      tagName.set((e.currentTarget as HTMLInputElement).value)
                    }
                  />

                  <label className="modal-field-label" htmlFor="create-tag-msg">
                    Annotation message (optional)
                  </label>
                  <textarea
                    id="create-tag-msg"
                    className="text-input modal-textarea"
                    rows={3}
                    placeholder="Leave empty to create a lightweight tag"
                    value={tagMessage}
                    disabled={submitting}
                    onInput={(e) =>
                      tagMessage.set((e.currentTarget as HTMLTextAreaElement).value)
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
                    disabled={() => submitting.get() || !tagName.get().trim()}
                  >
                    {() => (submitting.get() ? "Creating..." : "Create Tag")}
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
