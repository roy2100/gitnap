---
goal: Add branch cleanup with last active time, remote sync visibility & actions (fetch/pull/push/publish), and simple commit workflow
---

# Plan: Core GitHub Desktop Workflows

## Goal

Upgrade `mygit` from a mostly read-only repository inspector to a daily-driver GitHub Desktop replacement by implementing three missing core workflows:

1. **Branch cleanup with last active time**: Display relative last-commit time per branch (sorted by recent committer activity) and support deleting non-current local branches (safe `-d` by default, with explicit force `-D` confirmation when unmerged).
2. **Remote sync visibility & actions**: Surface ahead/behind tracking counts, mark unpushed local commits (`↑`), list incoming remote commits (`↓`, inspectable with full commit detail and diff), and provide TopBar Fetch / Pull / Push / Publish controls.
3. **Simple commit workflow**: Provide GitHub Desktop-style file selection checkboxes in the Changes list and a pinned commit composer (`Summary`, `Description`, `Cmd+Enter`, `Commit to <branch>`).

## Key Design Decisions & Trade-offs

- **Local-only mutation safety**: Branch deletion defaults to `git branch -d` and only offers `-D` in the modal after Git rejects deletion as unmerged. Switching branches never auto-stashes or forces.
- **Non-interactive network Git runner**: `runGitNetwork` uses a 60s timeout and `GIT_TERMINAL_PROMPT=0` so `fetch`, `pull`, and `push` never hang waiting for stdin while continuing to use SSH agent and macOS credential helpers.
- **Unpushed & incoming commit detection**:
  - When upstream `@{u}` is configured, `HEAD..@{u}` gives incoming commits (`↓`) and `@{u}..HEAD` gives unpushed commits (`↑`).
  - When no upstream is configured on a repo with a remote, `HEAD --not --remotes` marks commits absent from all remote refs without falsely marking shared history.
- **Unified Changes commit model**: Matching GitHub Desktop's unified Changes view (diffing working tree + index against `HEAD`), checked files are staged via `git add --` and unchecked staged files are unstaged (`git reset HEAD --`, or `git rm --cached -f --` on unborn `HEAD`) before `git commit`.
- **Keep read-only queries lock-free**: `runGit` preserves `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `-c core.quotepath=false`, and `--literal-pathspecs`.

## Steps

1. Write this living plan (`docs/plan-desktop-core-workflows.md`).
2. Update `internal/git/`:
   - `runner.go`: add `runGitNetwork` (60s timeout + `GIT_TERMINAL_PROMPT=0`).
   - `types.go`: add `SyncStatus`, `RepoInfo.Sync`, `BranchInfo.LastActive` / `LastActiveAt`, and `CommitSummary.Unpushed`.
   - `branch.go`: sort branches by `-committerdate`, include last active time, add `DeleteBranch(path, branch, force)`.
   - `sync.go`: add `GetSyncStatus`, `GetIncomingCommits`, `FetchRemote`, `PullBranch`, `PushBranch`, and `getUnpushedHashes`.
   - `repo.go`: wire `Sync` into `GetRepoInfo`, `Unpushed` into `GetCommits`, and share `parseCommitLog`.
   - `commit.go`: add `CommitChanges(path, summary, description, selectedPaths)`.
   - Add/update Go unit tests (`branch_test.go`, `sync_test.go`, `commit_test.go`).
3. Expose new `GitService` methods in `gitservice.go` and regenerate TypeScript bindings (`wails3 generate bindings -clean=true -ts -i`).
4. Update Frontend (`frontend/src/`):
   - `DeleteBranchModal.tsx`: safe delete confirmation + unmerged force-delete flow.
   - `TopBar.tsx`: branch last-active label + delete button, plus state-driven Fetch / Pull / Push / Publish controls and ahead/behind badges.
   - `Sidebar.tsx`: Changes master/per-file checkboxes + pinned commit composer; History incoming commits section + unpushed commit indicators.
   - `App.tsx`: state wiring, parallel loading, unchecked key tracking, and async handlers.
   - `styles/app.css`: styling aligned with existing GitHub Desktop tokens.
5. Update `AGENTS.md` scope and verify via `tsc --noEmit`, `pnpm build`, and `go test -count=1 ./...`.

## Risks

- `git branch -d` error localization: `LC_ALL=C` ensures `"not fully merged"` phrasing stays consistent for force-delete detection.
- Unborn `HEAD` commits & renames: `git reset HEAD --` fails on unborn `HEAD`, so `CommitChanges` branches to `git rm --cached -f --` when `HEAD` does not exist yet.

## Outcome

Shipped all three workflows:
- **Branch cleanup & last active time**: `ListBranches` sorts by `-committerdate` and includes `LastActive` / `LastActiveAt`; `DeleteBranch` supports safe (`-d`) and forced (`-D`) deletion; `TopBar` shows last active time and hover delete icon per non-current branch; `DeleteBranchModal` handles confirmation and automatic unmerged force-delete prompt.
- **Remote sync visibility & actions**: `GetSyncStatus`, `GetIncomingCommits`, `FetchRemote`, `PullBranch`, and `PushBranch` (including `-u` branch publish) power the TopBar Fetch/Pull/Push/Publish button with ahead/behind badges (`↓N` / `↑M`), History tab incoming remote commits section (`HEAD..@{u}` with full commit/diff inspection), and `↑` markers on unpushed local commits (`@{u}..HEAD` or `HEAD --not --remotes`).
- **Simple commit workflow**: `CommitChanges` handles partial file selection, renames, deletions, and unborn `HEAD`; `Sidebar` provides master/per-file checkboxes and a pinned commit composer (`Summary`, `Description`, `Cmd+Enter`, `Commit to <branch>`).

Deviations from plan:
- In `CommitChanges`, renamed files (`R`) only pass `ch.Path` (not `ch.OldPath`) to `git add --` because `git mv` already removes `OldPath` from the index and working tree; `toUnstage` still includes both `OldPath` and `Path` when a staged rename is unchecked.

Verified:
- `wails3 generate bindings -clean=true -ts -i` regenerated 1 service, 19 methods, 14 models.
- `pnpm exec tsc --noEmit && pnpm build` exited 0.
- `go test -count=1 ./...` passed (`mygit/internal/git`, `mygit/internal/store`, and root package compilation).
