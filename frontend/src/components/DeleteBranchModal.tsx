import { useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import type { BranchInfo } from "../../bindings/gitnap/internal/git/models";

interface DeleteBranchModalProps {
  branch: BranchInfo | null;
  isDefault: boolean;
  onClose: () => void;
  onConfirmDelete: (branchName: string, force: boolean) => Promise<void>;
}

export function DeleteBranchModal({
  branch,
  isDefault,
  onClose,
  onConfirmDelete,
}: DeleteBranchModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [needsForce, setNeedsForce] = useState(false);

  useEffect(() => {
    setSubmitting(false);
    setError("");
    setNeedsForce(false);
  }, [branch]);

  useEffect(() => {
    if (!branch) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [branch, submitting, onClose]);

  if (!branch) return null;

  const handleDelete = async (force: boolean) => {
    setSubmitting(true);
    setError("");
    try {
      await onConfirmDelete(branch.name, force);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!force && /not fully merged/i.test(msg)) {
        setNeedsForce(true);
      }
      setError(msg);
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={() => {
        if (!submitting) onClose();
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
            onClick={onClose}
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
          {isDefault && (
            <div className="modal-warning">
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>This is the repository&apos;s default branch.</span>
            </div>
          )}
          {needsForce && (
            <div className="modal-warning">
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>
                This branch contains unmerged commits. Force deleting will remove
                the local branch reference permanently.
              </span>
            </div>
          )}
          {error && !needsForce && <div className="modal-error">{error}</div>}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          {needsForce ? (
            <button
              type="button"
              className="btn btn-danger"
              disabled={submitting}
              onClick={() => handleDelete(true)}
            >
              {submitting ? "Deleting..." : "Force Delete"}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              disabled={submitting}
              onClick={() => handleDelete(false)}
            >
              {submitting ? "Deleting..." : "Delete"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
