# Plan: Everyday Commit Workflows (M2)

## Goal

Close the remaining daily local Git workflow gaps identified against `VISION.md`:
1. **Discard Changes** (single file or all working changes, moving untracked files safely to macOS Trash).
2. **Undo Last Commit & Amend Last Commit** (soft-reset `HEAD~1` with composer refill; amend message and/or staged files).
3. **Create Branch & Remote Branch Checkout** inside the TopBar branch switcher.
4. **File-Level External Actions** in `FileContextMenu` (`Reveal in Finder`, `Open in VS Code`, `Add to .gitignore`, `Discard Changes...`).

## Key Design Decisions & Trade-offs

1. **Safe Untracked Discard via macOS `/usr/bin/trash`**
   - Untracked files cannot be recovered by Git if deleted. Moving them via macOS `/usr/bin/trash` (with `os.RemoveAll` fallback if unavailable) gives users Trash recovery without triggering AppleScript/Finder permission prompts.
   - Tracked files are restored cleanly per status: newly staged (`A`) files are unstaged (`git reset -q HEAD --`) and moved to Trash; renames (`R`) unstage both paths, restore `OldPath` from `HEAD`, and trash the new path; modified/deleted (`M`, `D`, `U`, `C`) use `git checkout HEAD --`.

2. **Undo Last Commit & Amend**
   - `UndoLastCommit` reads `HEAD` subject/body, then runs `git reset --soft HEAD~1` (or `git update-ref -d HEAD` for the root commit) and returns the subject/description so the composer auto-refills immediately.
   - Shown in `Sidebar` below the commit form only when the repository has commits, is not detached, and either has no remote or `HEAD` is unpushed (preventing accidental rewriting of pushed history).
   - `AmendCommit` uses a separate RPC method (keeping `CommitChanges` backward-compatible) and permits message-only amends when no working files are selected.

3. **Remote Branches in `BranchList`**
   - Extend `BranchList` with `RemoteBranches []BranchInfo` from `git for-each-ref refs/remotes` (excluding `*/HEAD`).
   - `CheckoutRemoteBranch(path, remoteBranch)` checks whether the corresponding local branch already exists: if so, switches to it; otherwise runs `git switch --track <remoteBranch>`.

4. **Path Traversal Safety for File-Level Actions**
   - `RevealFileInFinder`, `OpenFileInEditor`, `IgnoreFile`, and `DiscardChanges` resolve and verify that the target path stays strictly inside the validated repository root (`filepath.Rel` check rejecting `..`).

## Steps

1. **Backend (`internal/git/`, `open_external.go`, `gitservice.go`, `server.go`)**
   - Add `DiscardTarget` and `UndoCommitResult` types and `RemoteBranches` on `BranchList` in `internal/git/types.go`.
   - Create `internal/git/discard.go` (`DiscardChanges`, `IgnoreFile`) and `internal/git/discard_test.go`.
   - Add `UndoLastCommit` and `AmendCommit` in `internal/git/commit.go` (+ tests in `commit_test.go`).
   - Add `RemoteBranches` population and `CheckoutRemoteBranch` in `internal/git/branch.go` (+ tests in `branch_test.go`).
   - Add `revealFileInFinder` and `openFileInVSCode` in `open_external.go`, wire all RPCs in `gitservice.go`, `server.go`, and `frontend/bindings/gitnap/`.
2. **Frontend UI (`frontend/src/`)**
   - Create `DiscardChangesModal.tsx` for safe confirmation before discarding single or all files.
   - Upgrade `FileContextMenu.tsx` with `Reveal in Finder`, `Open in VS Code`, `Add to .gitignore` (untracked), and `Discard Changes...` (Changes tab).
   - Upgrade `TopBar.tsx` branch popover with `+ New Branch` button, quick create-from-filter row, and `Remote Branches` section.
   - Upgrade `Sidebar.tsx` commit composer with `Amend last commit` toggle and `Undo` strip for the latest local commit, plus `Discard all` action in the Changes select bar.
   - Wire all handlers and modals in `App.tsx` and styles in `app.css`.
3. **Verification**
   - Run `go test -count=1 ./...`.
   - Run `cd frontend && pnpm run typecheck && pnpm run check:jsx && pnpm test && pnpm build`.
   - Build and install `/Applications/GitNap.app`.

## Risks & Edge Cases

- **Unborn repo (0 commits)**: `DiscardChanges` must handle staged files without `HEAD` via `git rm --cached -f`, and `UndoLastCommit` / `AmendCommit` must be disabled in UI and return clear errors in Go.
- **Root commit undo**: `HEAD~1` does not exist for the initial commit; `git update-ref -d HEAD` handles it safely.
- **Amend with 0 changed files**: `canCommit` in `Sidebar.tsx` must allow submitting when `amendMode` is enabled and summary is non-empty, even if `selectedCount === 0`.

## Outcome

- **Shipped**:
  - **Discard Changes**: `internal/git/discard.go` (`DiscardChanges` with macOS `/usr/bin/trash` safety for untracked/newly-added files) + `DiscardChangesModal.tsx`, wired to both single-file right-click menu and the Changes `Discard all` button.
  - **Undo & Amend Last Commit**: `UndoLastCommit` (handles both `HEAD~1` and root commit) and `AmendCommit` (supports message-only amends) in `internal/git/commit.go`, paired with the `Amend last commit` toggle and `Undo` strip in `Sidebar.tsx`.
  - **Create Branch & Remote Branches**: `ListBranches` now returns `RemoteBranches` and `CheckoutRemoteBranch` switches/tracks remote branches; `TopBar.tsx` adds `+ New`, quick create-from-filter, and a `Remote Branches` section.
  - **File-Level External Actions**: `RevealFileInFinder`, `OpenFileInEditor`, and `IgnoreFile` wired into `FileContextMenu.tsx`.
- **Deviations**: None.
- **Verification**: `pnpm run typecheck`, `pnpm run check:jsx`, `pnpm test` (41/41), `go test -count=1 ./...` (all 5 packages), and `./scripts/install-macos.sh` all passed.
- **Follow-up ideas**:
  - M3: Hunk-level partial staging in `DiffView`, branch-switch dirty worktree Stash prompt, and conflict-state banner with one-click Open in Editor / Abort.
