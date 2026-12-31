# Plan: Per-Repo Coordinator & Live Repo Watcher (P0 + P1)

## Goal

Make GitNap resilient and responsive when external agents (Claude Code, Codex, Antigravity, etc.) concurrently mutate the same local Git repository (rapid file writes, `git add`/`commit`/`push`, branch switches) alongside human inspection in GitNap.

## Key Design Decisions & Trade-offs

1. **Per-Repo Coordinator (`internal/git/coordinator.go`) — P0**
   - **Snapshot Single-Flight**: Concurrent `GetRepoSnapshotContext` calls for the same repo share one in-flight `git status --porcelain=v2 --branch -z -uall`. The underlying git call runs under its own timeout context so one cancelled HTTP caller does not abort other callers sharing the same flight, while each waiter still honors its own `ctx.Done()`.
   - **Read Concurrency Cap**: Per-repo semaphore (`maxConcurrentReads = 3`) caps concurrent `git diff` / `git show` subprocesses so rapid clicking never saturates disk I/O alongside an active agent. Waiters honor `ctx.Done()`.
   - **Serialized Writes + Transient Lock Retry**: Mutating operations (`CommitChanges`, `SwitchBranch`, `DeleteBranch`, `FetchRemote`, `PullBranch`, `PushBranch`) acquire a per-repo write mutex and retry transient Git lock errors (`index.lock`, `Unable to create '...lock': File exists`, `cannot lock ref`) with short backoff (`50ms`, `150ms`, `300ms`) so brief overlap with an external agent resolves transparently.

2. **Debounced Repo Watcher + SSE (`/api/events`) — P1**
   - **On-Demand Subscription**: `GET /api/events?repo=<path>` streams Server-Sent Events (`event: repo_changed`) for the requested repository. The watcher manager only watches repositories with at least one active SSE subscriber and tears down watchers automatically when subscribers disconnect.
   - **Authentication**: Frontend connects using `fetch()` streaming with the existing `X-MacWebShell-Token` header (avoiding tokens in URLs) and `AbortController` cleanup + exponential reconnect backoff.
   - **Priority `.git` + Bounded Worktree Watching (`fsnotify`)**:
     - Always watches `.git`, `.git/refs`, `.git/refs/heads`, `.git/refs/remotes` first so external `commit`, `checkout`, `fetch`, `pull`, and `push` are always detected regardless of repository size.
     - Watches working-tree directories up to `maxWatchedDirs = 256`, skipping noisy/generated directories (`node_modules`, `dist`, `bin`, `.build`, `target`, `.venv`, etc.) so macOS file descriptor limits (`ulimit -n`) are never exhausted on large monorepos.
   - **Trailing Debounce + Max-Wait Coalescing**: Coalesces bursts of file writes over a `350ms` trailing window with a `1500ms` max-wait ceiling so continuous agent writes still yield steady ~1.5s UI updates without starving or flooding. Events carry `kind: "git" | "worktree"` (coalescing to `"git"` when both occur in one window).
   - **Targeted Frontend Refresh**:
     - `"worktree"` events refresh `GetRepoSnapshot` (sidebar changes + current working diff) without redundantly re-fetching `ListBranches` or `GetCommits`.
     - `"git"` events refresh both snapshot and secondary data (branches, incoming commits, commit history).
     - `window.focus` refresh remains as a fallback when SSE is not connected.

## Steps

1. Add `github.com/fsnotify/fsnotify` dependency.
2. Implement `internal/git/coordinator.go` and wire `GitService` read/write paths through it.
3. Implement `internal/watcher/watcher.go` (multi-subscriber debounced repo watcher) and expose `GET /api/events` in `server.go` (with graceful shutdown in `main.go`).
4. Add `subscribeRepoEvents` in `frontend/bindings/gitnap/gitservice.ts` and wire live refresh in `frontend/src/App.tsx`.
5. Add unit tests for coordinator (single-flight, lock retry, read cancellation), watcher (debouncing, `.git` vs `worktree` classification), and SSE endpoint; run full Go + frontend verification and record Outcome.

## Risks & Mitigations

- **macOS FD limits (`kqueue` via `fsnotify`)**: Mitigated by prioritizing `.git` metadata dirs and capping working-tree watched dirs at 256 with an ignore list for build/dependency directories.
- **Self-triggered refresh storms**: Mitigated by skipping SSE-triggered refreshes while GitNap's own `isCommitting` / `syncAction` is active, and by coalescing in-flight `GetRepoSnapshot` calls via single-flight.
- **Graceful server shutdown with open SSE streams**: `main.go` cancels a root server context on `SIGINT`/`SIGTERM` so SSE handlers exit cleanly before `srv.Shutdown`.

## Outcome

### Shipped
- **P0 — `RepoCoordinator`** (`internal/git/coordinator.go`, `internal/git/coordinator_test.go`, `gitservice.go`):
  - Single-flight coalescing for concurrent `GetRepoSnapshotContext` calls per repository (caller cancellation does not abort shared flight for other waiters).
  - Per-repo read concurrency cap (`maxConcurrentReads = 3`) for `GetWorkingFileDiffContext` and `GetCommitFileDiffContext` with context cancellation.
  - Serialized per-repo write mutex with short backoff retries (`50ms`, `150ms`, `300ms`) for transient `.git/index.lock` / ref-lock contention on `CommitChanges`, `SwitchBranch`, `DeleteBranch`, `FetchRemote`, `PullBranch`, and `PushBranch`.
- **P1 — `RepoWatcher` & SSE `/api/events`** (`internal/watcher/watcher.go`, `internal/watcher/watcher_test.go`, `server.go`, `server_test.go`, `main.go`, `frontend/bindings/gitnap/gitservice.ts`, `frontend/src/App.tsx`):
  - On-demand `fsnotify`-based per-repo watcher prioritizing `.git` metadata directories (`HEAD`, `index`, `packed-refs`, `refs/**`, including linked worktrees) and capping working-tree directories at 256 while skipping build/dependency directories and lock/temp files.
  - Trailing debounce (`350ms`) with max-wait ceiling (`1500ms`) and `KindGit` > `KindWorktree` coalescing.
  - Authenticated SSE endpoint `GET /api/events?repo=<path>` with 25s keepalive heartbeats and clean shutdown on `SIGINT`/`SIGTERM`.
  - Frontend streaming subscriber (`SubscribeRepoEvents`) with automatic exponential-backoff reconnect and targeted refresh (`worktree` updates snapshot/working diff only; `git` refreshes snapshot + branches/commits; skipped during GitNap's own commit/sync).

### Deviations from Plan
- None; all planned components shipped as designed.

### Follow-up Ideas (P2)
- Working-tree diff fingerprint cache (`headOid + mtime + size`) to return `unchanged` when a watcher refresh does not alter the currently viewed file.
- Non-disruptive in-diff banner ("File updated on disk · Reload") when the currently scrolled file changes mid-read.
