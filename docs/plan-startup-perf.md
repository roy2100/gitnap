# Startup Performance Optimization Plan

## Goal
Significantly reduce cold-start latency from process launch to interactive first paint (including the initial working-tree diff and syntax highlighting) without sacrificing any correctness, git CLI invariants, or UI responsiveness.

## Root-Cause Findings (Baseline)
1. **Redundant & sequential `git` subprocess spawns (~22–28 processes on startup)**:
   - `GetRepoInfo` ran `ValidateRepo` + `rev-parse --verify HEAD` + `symbolic-ref` + `GetWorkingChanges` (`git status --porcelain=v1 -z -uall`) + `GetSyncStatus`, while the frontend simultaneously called `GetWorkingChanges` a second time.
   - `GetCommits` ran `rev-parse --verify HEAD` + `git log` + `symbolic-ref` + `GetSyncStatus` (`rev-parse @{u}` + `rev-list --count`) + `rev-list @{u}..HEAD`.
   - `ListBranches` and `GetIncomingCommits` each ran `ValidateRepo` (`rev-parse --show-toplevel`) even when passed a repository root.
2. **Sequential frontend startup waterfall & wasted eager work (`frontend/src/App.tsx`)**:
   - `ListRepos()` IPC -> `Promise.all` waiting on 5 calls (including `GetCommits`, `GetIncomingCommits`, `ListBranches`) -> `GetWorkingFileDiff` only started after all 5 finished.
   - Duplicate `GetCommits`: `loadRepositoryData` fetched commits and the `[activeRepoPath, debouncedCommitFilter]` `useEffect` fired on the same initial mount for `""`.
   - Hidden-tab eager fetch: setting `selectedCommitHash` immediately triggered `GetCommitDetail` (`git show --raw --numstat -M`) even while the user was on the `changes` tab.
   - `lastRefreshMsRef` initialized to `0`, risking an extra `onFocus` refresh right after startup.
3. **Idle Go backend during WKWebView initialization**:
   - `main.go` read `cfg.ActiveRepo` before `app.Run()`, then waited passively until React mounted and initiated IPC calls.
4. **Shiki Web Worker bundle bloat**:
   - `frontend/vite.config.ts` omitted `worker: { format: "es" }`, causing Vite to emit an IIFE worker (`highlight.worker-D4D4rwg-.js`, 2.7 MB / 2,844 KB approx) with all 34 Shiki languages inlined alongside duplicate split chunks in `frontend/dist/assets/` (5.8M total) embedded into `bin/mygit` (14 MB).

## Key Design Decisions & Trade-Offs
- **Single-command `git status --porcelain=v2 --branch -z -uall`**:
  - Replaces separate `rev-parse --verify HEAD`, `symbolic-ref`, `GetWorkingChanges`, `rev-parse @{u}`, and `rev-list --count` calls with one `git` process via `GetRepoSnapshot`.
  - When no upstream exists (`# branch.upstream` absent), falls back to `detectRemote(top)` so local-only repos still discover `origin`/remotes for Publish.
- **Fast-path `resolveRepoRoot(path)`**:
  - Checks `os.Stat(filepath.Join(clean, ".git"))` before spawning `git rev-parse --show-toplevel`, keeping subdirectory and invalid-path handling intact.
- **Parallel Go startup prewarm (`GetStartupSnapshot`)**:
  - `main.go` starts prewarming `cfg.ActiveRepo`'s snapshot + first working diff right before `app.Run()`, consumed once by `App.tsx` on mount (`skipNextRepoLoadPathRef` + `skipNextDiffKeyRef`).
- **Progressive two-phase frontend loading**:
  - Phase 1 (`GetRepoSnapshot`) unblocks `RepoInfo`, `Changes`, and `GetWorkingFileDiff` immediately; Phase 2 (`ListBranches`, `GetCommits`, conditional `GetIncomingCommits` when `behind > 0`) runs asynchronously in the background.
  - `GetCommitDetail` is gated on `activeTab === "history"`.
- **ES-module Vite Worker (`worker: { format: "es" }`)**:
  - Allows the worker to reuse Rollup's lazy per-language dynamic imports instead of inlining all 34 grammars.

## Implementation Steps
1. Document plan and baseline in `docs/plan-startup-perf.md`.
2. Consolidate backend `git` calls (`internal/git/types.go`, `parser.go`, `repo.go`, `branch.go`, `sync.go`) and add unit tests (`parser_test.go`, `repo_test.go`).
3. Add Go startup prewarming (`gitservice.go`, `main.go`).
4. Regenerate Wails TypeScript bindings (`wails3 generate bindings -clean=true -ts -i`).
5. Configure `worker: { format: "es" }` in `frontend/vite.config.ts`.
6. Refactor `frontend/src/App.tsx` for single-IPC hydration, two-phase repo loading, duplicate-effect/hidden-tab guards, and `focus` throttle.
7. Verify frontend build, all Go tests, production `wails3 build`, and record measured before/after metrics under `## Outcome`.

## Risks
- Subtle differences between porcelain v1 and v2 (e.g. `.` vs `' '` in status XY pairs, `2` rename/copy token count, `u` unmerged field count, detached OID length, unborn `# branch.oid (initial)`). Mitigated by thorough unit tests comparing `GetRepoSnapshot` against `GetRepoInfo` + `GetWorkingChanges`.
- `worker: { format: "es" }` compatibility in WKWebView (`wails://`). Verified by building and inspecting emitted assets and worker chunk imports.

## Outcome
### Shipped
1. **Consolidated backend git subprocesses (`internal/git/`)**:
   - Added `RepoSnapshot`, `ParsedStatusV2`, and `ParseStatusPorcelainV2Z` for `git status --porcelain=v2 --branch -z -uall`.
   - Added `resolveRepoRoot` `.git` stat fast-path and `GetRepoSnapshot` (single `git status` call for branch, OID, detached/unborn state, upstream, ahead/behind counts, and working changes; `GetRepoInfo` now delegates to it).
   - Added `GetWorkingFileDiffWithHead` so callers that already know `HasCommits` skip `rev-parse --verify HEAD`.
   - Updated `ListBranches` and `GetIncomingCommits` to use `resolveRepoRoot`, and streamlined `GetCommits` (`getUnpushedHashesFast` + unborn error handling without an upfront `rev-parse --verify HEAD`).
2. **Parallel Go startup prewarming (`gitservice.go`, `main.go`)**:
   - `main()` invokes `gitService.prewarmStartup(cfg)` before `app.Run()`, precomputing the active repo's snapshot and first file diff concurrently with WKWebView startup and serving it via `GetStartupSnapshot()`.
3. **Vite worker format fix (`frontend/vite.config.ts`)**:
   - Set `worker: { format: "es" }` so `highlight.worker` shares lazy per-language dynamic chunks instead of inlining all 34 Shiki grammars.
4. **Frontend progressive loading & bug fixes (`frontend/src/App.tsx`)**:
   - Single-IPC startup hydration via `GetStartupSnapshot()` with `skipNextRepoLoadPathRef` and `skipNextDiffKeyRef`.
   - Two-phase `loadRepositoryData` via `GetRepoSnapshot`: unblocks `RepoInfo`, `Changes`, and `GetWorkingFileDiff` immediately while loading branches, commits, and incoming commits (only when `behind > 0`) in the background.
   - Eliminated duplicate initial `GetCommits` (`lastLoadedCommitFilterRef`), gated `GetCommitDetail` on `activeTab === "history"`, and guarded `onFocus` against startup/in-flight double refreshes (`lastRefreshMsRef` initialized to `Date.now()`, `isRefreshingRef`).

### Measured Before / After
- **`highlight.worker-*.js` size**: `2,806,427` bytes (2.7 MB) → `180,773` bytes (~180.8 KB, **-93.6%**)
- **`frontend/dist/assets` total size**: `5.8M` → `4.4M`
- **`bin/mygit` production binary size**: `15,109,586` bytes → `13,623,522` bytes (**-1,486,064 bytes / ~1.42 MiB**)
- **Critical-path startup IPC & `git` subprocesses**:
  - Before: 3 sequential frontend-initiated IPC rounds (`ListRepos` → 5-way `Promise.all` including duplicate `GetWorkingChanges` + duplicate `GetCommits` + `GetCommitDetail` → `GetWorkingFileDiff`), spawning ~22–28 `git` subprocesses serially/concurrently after WebView mount.
  - After: 1 `GetStartupSnapshot()` IPC prewarmed in Go in parallel with WKWebView initialization (1 `git status --porcelain=v2` + 1 first-file `git diff`), followed by non-blocking background loads for branches and commits (and `GetIncomingCommits` skipped when `behind == 0`; `GetCommitDetail` deferred until switching to `History`).

### Verification
- `cd frontend && pnpm exec tsc --noEmit && pnpm build`: passed.
- `go test -count=1 ./...`: passed (`mygit`, `mygit/internal/git`, `mygit/internal/store`).
- `wails3 build`: passed, produced `bin/mygit` (`13,623,522` bytes).

### Follow-up UX / Warm-Start Enhancements
- **Static HTML Boot Skeleton (`frontend/index.html`)**: Inline `.boot-shell` titlebar/topbar/sidebar placeholder rendered immediately inside `#root` before JS bundle evaluation, replaced seamlessly on React mount.
- **macOS Hide-on-Close & Warm Reopen (`main.go`)**: Closing the window flushes window size and hides the window (`e.Cancel()` + `win.Hide()`) instead of terminating; `Cmd+Q` / Quit sets `windowLifecycle.beginQuit()` via `ShouldQuit` / `ApplicationWillTerminate` to exit cleanly, and `ApplicationShouldHandleReopen` restores, shows, and focuses the warm window immediately.

