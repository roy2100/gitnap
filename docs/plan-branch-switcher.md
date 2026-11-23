---
goal: Add GitHub Desktop-style branch switching (Branches tab only, no Pull Requests, no New Branch)
---

# Plan: Branch Switcher

## Goal

Make the TopBar "Current Branch" button open a GitHub Desktop-style branch
popover (filter box, Default Branch section, Other Branches section) that
lists **local branches only** and switches via `git switch`. No Pull Requests
tab, no New Branch button.

## Scope

In:

- `internal/git`: `BranchInfo` / `BranchList` types, `ListBranches`,
  `SwitchBranch` (validated `git switch`), unit tests.
- `GitService`: `ListBranches(path)` / `SwitchBranch(path, branch)` bindings.
- Frontend: clickable branch button + `BranchPopover`, App-level branch state
  with monotonic sequence guard, minimal CSS reusing `.repo-popover` styles.
- Regenerate Wails bindings, rebuild frontend, run `go test`.

Out:

- Pull Requests tab, New Branch button, remote-branch tracking creation.
- Fetch/pull/stash flows. Dirty-worktree conflicts surface as errors only.
- Detached-HEAD switching (list shows local branches; detached state keeps
  showing current `repoInfo.branch` label as today).

## Steps

1. Backend types (`internal/git/types.go`): add `BranchInfo{Name, IsCurrent}`
   and `BranchList{Branches, Current, DefaultBranch}`.
2. Backend queries (`internal/git/repo.go` or new `branch.go`):
   - `ListBranches`: `git for-each-ref --format=%(HEAD)%00%(refname:short) -z
     refs/heads` (NUL-delimited); current = entry marked `*`.
   - Default branch: `git symbolic-ref refs/remotes/origin/HEAD`
     (`refs/remotes/origin/<name>` -> `<name>`); empty when no origin.
   - `SwitchBranch`: validate with `git check-ref-format --branch <name>`
     plus reject leading `-`; run `git switch <name>`; return fresh
     `GetRepoInfo`.
3. `GitService.ListBranches` / `GitService.SwitchBranch` (`(T, error)` only).
4. Regenerate bindings (`wails3 generate bindings -clean=true -ts -i`).
5. Frontend `TopBar`: branch button toggles popover with filter, Default /
   Other sections, current checkmark; click -> `onSwitchBranch`.
6. `App.tsx`: branch list state + load on repo change/refresh/switch success;
   switch failure -> error banner, keep selection unchanged.
7. Minimal CSS additions reusing popover styles.
8. Verify: `pnpm exec tsc --noEmit && pnpm build`, `go test -count=1 ./...`.
9. Manual test steps for user (no headless browser self-test).

## Risks / Open Questions

- First mutating op in a read-only app (explicitly requested by user).
  `GIT_OPTIONAL_LOCKS=0` in `runGit` only skips optional locks; `switch`
  takes mandatory ref/index locks, so it should work -- verify by real run.
- Dirty worktree: `git switch` refuses when it would overwrite local changes.
  Conventional default: surface stderr in the error banner, no force, no
  stash. No data-loss path by construction.
- `check-ref-format` rejects odd but legal names the same way git would;
  acceptable for a switcher UI.

## Complexity

Medium (new backend file + service methods + new popover component + bindings).

## Outcome

Done. `Current Branch` button now opens a popover with Filter, Default Branch
and Other Branches sections (local branches only, no PR tab, no New Branch).
Switching runs validated `git switch` and reloads repo data; dirty-worktree
conflicts surface in the error banner with no force/stash path.

Deviations from plan:

- This git's `for-each-ref` has no `-z` flag: used embedded `%00` field
  separator with newline-terminated entries instead (ref names cannot contain
  newlines, so line splitting is safe). Verified empirically with `xxd`.
- Removed the unclickable branch-button CSS overrides (`cursor: default`,
  transparent hover) since the button is now interactive.
- `GIT_OPTIONAL_LOCKS=0` does not block `git switch` (mandatory locks only);
  confirmed by the new integration tests running real switches.

Verified: `pnpm exec tsc --noEmit` + `pnpm build` pass,
`go test -count=1 ./...` passes (new `branch_test.go`: list/switch,
invalid-name rejection, dirty-overwrite refusal). Not committed.
