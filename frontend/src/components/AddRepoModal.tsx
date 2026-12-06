import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { GitService } from "../../bindings/gitnap";

interface AddRepoModalProps {
  open: boolean;
  onClose: () => void;
  onAdded: (repoPath: string) => Promise<void> | void;
}

export function AddRepoModal({ open, onClose, onAdded }: AddRepoModalProps) {
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setPath("");
      setError("");
      setSubmitting(false);
      return;
    }
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleBrowse = async () => {
    setError("");
    try {
      const selected = await GitService.PickRepositoryFolder();
      if (selected) {
        setPath(selected);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = path.trim();
    if (!trimmed) {
      setError("Please enter or choose a local repository directory.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await onAdded(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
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
            onClick={onClose}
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
                ref={inputRef}
                id="repo-path-input"
                type="text"
                className="text-input"
                placeholder="repository path"
                value={path}
                onChange={(e) => {
                  setPath(e.target.value);
                  if (error) setError("");
                }}
              />
              <button type="button" className="btn" onClick={handleBrowse}>
                Choose...
              </button>
            </div>
            {error && <div className="modal-error">{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !path.trim()}
            >
              {submitting ? "Adding..." : "Add Repository"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
