# Plan: Tag Support & Commit Context Actions (M1)

## Goal

Add first-class local Git tag visibility and management (display, create, delete, push) alongside a lightweight History commit context menu (`Copy SHA`, `Copy Commit Message`, `Create Tag...`, `Create Branch from Commit...`, `Revert Commit`), aligned with `VISION.md`.

## Key Design Decisions & Trade-offs

1. **Tag-to-Commit Resolution via `for-each-ref` + `tag --points-at`**
   - In `GetCommits`, fetch all local tags once per page via `git for-each-ref --sort=-creatordate --format=%(objectname)%00%(*objectname)%00%(refname:short) refs/tags`. Using `%(*objectname)` peels annotated tags to their target commit SHA while falling back to `%(objectname)` for lightweight tags.
   - In `GetCommitDetail`, attach tags via `git tag --points-at <hash>` so single-commit inspection always reflects current tags.
   - Trade-off: Adds one fast read-only `git` invocation (< 2ms, `GIT_OPTIONAL_LOCKS=0`), avoiding fragile `--decorate` text parsing.

2. **Explicit Tag Push (Never Implicitly Pushed on Branch Push)**
   - `PushTag(path, name)` explicitly runs `git push <remote> refs/tags/<name>`.
   - Leaving `PushBranch` untouched prevents accidentally publishing local draft tags.

3. **Keep Virtualized History Row Height Fixed (`56px`)**
   - In `Sidebar.tsx`, render at most one compact tag pill plus a `+N` overflow badge inline on the commit row (with full tag names in `title`). Full interactive tag pills (with Push / Delete actions) live in `CommitDetailPane.tsx`.
   - Avoids variable-height virtualizer jitter on large histories.

4. **Invalidate `commitDetailCache` on Tag Mutations**
   - `App.tsx` caches `CommitDetail` by `repoPath\0hash`. Because tags are mutable metadata attached to immutable commits, creating or deleting a tag invalidates the target commit's cache entry and refreshes both the commit list and active commit detail.

5. **Safe Revert & Branch Creation**
   - `CreateBranch(path, branch, startPoint)` uses `git switch -c <branch> [startPoint]` after `check-ref-format --branch`.
   - `RevertCommit(path, hash)` uses `git revert --no-edit` (adding `-m 1` automatically for merge commits). If conflicts occur, the error is surfaced cleanly and repo state refreshes so conflicted files appear in `Changes`.

## Steps

1. **Backend (`internal/git/`)**
   - Add `Tags []string` (`json:"tags,omitempty"`) to `CommitSummary` and `CommitDetail` in `internal/git/types.go`.
   - Create `internal/git/tag.go` with `getTagsByCommit`, `getCommitTags`, `CreateTag`, `DeleteTag`, `PushTag` and unit tests in `internal/git/tag_test.go`.
   - Wire tag population into `GetCommits` and `GetCommitDetail` in `internal/git/repo.go`.
   - Add `CreateBranch` in `internal/git/branch.go` (+ tests in `branch_test.go`) and `RevertCommit` in `internal/git/commit.go` (+ tests in `commit_test.go`).
2. **Service & HTTP RPC (`gitservice.go`, `server.go`, `frontend/bindings/`)**
   - Expose `CreateTag`, `DeleteTag`, `PushTag`, `CreateBranch`, `RevertCommit` through `GitService` (serialized via `coord.Write`) and `/api/rpc/` in `server.go`.
   - Update TypeScript bindings in `frontend/bindings/gitnap/gitservice.ts` and `frontend/bindings/gitnap/internal/git/models.ts`.
3. **Frontend UI (`frontend/src/`)**
   - Add `Tag`, `RotateCcw`, `Upload` icons in `Icons.tsx`.
   - Render compact tag pills on History rows (`Sidebar.tsx`) and full interactive tag pills (Push / Delete / + Tag) in `CommitDetailPane.tsx`.
   - Add `CommitContextMenu.tsx`, `CreateTagModal.tsx`, `CreateBranchModal.tsx`, and `DeleteTagModal.tsx`.
   - Wire context menu, modals, cache invalidation, and post-action refresh in `App.tsx`, plus Nordic Air styles in `app.css`.
4. **Verification**
   - Run `go test -count=1 ./...`.
   - Run `cd frontend && pnpm run typecheck && pnpm run check:jsx && pnpm test && pnpm build`.

## Risks & Edge Cases

- **Annotated vs. lightweight tags**: Must peel annotated tag objects (`%(*objectname)`) so tags appear on the underlying commit.
- **Unborn repo / no remote**: `PushTag` must return a clear error when no remote is configured; UI disables or hides Push when `remote` is empty.
- **Detached HEAD or merge commit revert**: `RevertCommit` must handle merge commits (`-m 1`) and surface dirty-tree/conflict errors cleanly without corrupting UI state.

## Outcome

- **Shipped**:
  - Tag visibility on both History commit rows (`Sidebar.tsx`) and Commit Detail header (`CommitDetailPane.tsx`), resolving both lightweight and annotated tags via `for-each-ref` peeling (`%(*objectname)`) and `git tag --points-at`.
  - Tag creation (lightweight & annotated via `CreateTagModal.tsx`), local tag deletion (`DeleteTagModal.tsx`), and explicit remote tag push (`PushTag`) directly from Commit Detail tag pills.
  - History commit context menu (`CommitContextMenu.tsx`) supporting `Copy SHA`, `Copy Commit Message`, `Create Tag...`, `Create Branch from Commit...` (`CreateBranchModal.tsx`), and `Revert Commit` (auto-handling merge commits with `-m 1`).
  - Cache invalidation of `commitDetailCache` on tag create/delete so active commit details refresh immediately without losing file selection.
- **Deviations**: None.
- **Verification**: `pnpm run typecheck`, `pnpm run check:jsx`, `pnpm test` (41/41), `pnpm build`, and `go test -count=1 ./...` all passed.
- **Follow-up ideas**:
  - Add a subtle toast/confirmation indicator after `PushTag` succeeds or `Copy SHA` runs from the context menu.
  - Proceed to M2: Discard Changes, Undo/Amend Last Commit, Create Branch (including remote branches) in TopBar, and file-level external actions.
