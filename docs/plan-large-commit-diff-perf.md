---
goal: Eliminate latency and UI freezes when inspecting commits with large file counts or large diffs
---

# Plan: Large Commit & Diff Performance Optimization

## Goal

Make clicking and switching commits with large diffs (many changed files or multi-thousand-line file diffs) feel instantaneous without blocking the UI thread or breaking existing invariants (read-only lock-free queries, unified/split diff modes, inline word-diff, line wrapping, `Cmd+F` in-diff search, and keyboard navigation).

## Root Causes Identified

1. **`internal/git/repo.go` (`GetCommitDetail`)**: Runs 3 serial `git` subprocesses (`show --no-patch`, `diff-tree --name-status -M`, `diff-tree --numstat -M`), paying process startup 3x and running rename detection (`-M`) twice (~83ms -> ~22ms on a 20-file commit when consolidated).
2. **`internal/git/runner.go` & `internal/git/parser.go` (`GetCommitFileDiff`, `GetWorkingFileDiff`, `ParseUnifiedDiff`)**: Buffers unbounded `git` stdout into memory and runs `string(raw)` + `strings.Split` before checking `MaxDiffBytes` / `MaxDiffLines` (`IsTooLarge`). Also passes `-M` to `GetCommitFileDiff` even when `oldPath == ""`.
3. **`frontend/src/App.tsx`**: Changing `selectedCommitHash` triggers a wasted `GetCommitFileDiff` with the new hash and previous commit's `selectedCommitFile` before `GetCommitDetail` resolves; no LRU cache exists for immutable commit details or commit file diffs.
4. **`frontend/src/lib/highlighter.ts`**: Runs synchronous main-thread Shiki JS-regex tokenization across all hunks (and tokenizes `context` lines twice across `oldLines` and `newLines`), freezing the UI on multi-thousand-line diffs and causing a second full DOM re-render.
5. **`frontend/src/components/DiffView.tsx` & `frontend/src/components/CommitDetailPane.tsx`**: Full non-virtualized DOM rendering (`<table>` up to 10,000 `<tr>` rows with line-wrapping; full `files.map` for changed files), even though `@tanstack/react-virtual` is already installed and used in `Sidebar.tsx`.

## Key Design Decisions & Trade-offs

- **Single-process `GetCommitDetail`**: Consolidate into `git show --first-parent -m --format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1e --raw --numstat -M -z <hash>`. Parse metadata before `\x1e`, `--raw` entries (tokens starting with `:`, after trimming leading `\n` on the first token; `R`/`C` consume 2 path tokens, others 1), and `--numstat` entries (remaining tokens with `\t`; `add\tdel\t` with empty 3rd field consumes `oldPath` + `newPath`). Preserve `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `-c core.quotepath=false`, `--literal-pathspecs`, and verify unborn/root/merge/rename/binary/empty commits.
- **Streaming large-diff bailout**: Add `runGitBounded(ctx, repoPath, maxBytes, maxLines, args...)` (used when `!forceLoad`) that reads stdout incrementally, detects binary header markers early, and cancels the child process as soon as byte or line limits are exceeded (returning a truncated marker so `ParseUnifiedDiff` immediately returns `IsTooLarge` without allocating/splitting multi-MB output). Also check `IsTooLarge` in `ParseUnifiedDiff` before `strings.Split` when not binary. Only pass `-M` in `GetCommitFileDiff` when `oldPath != "" && oldPath != filePath`.
- **Fix double-fetch + bounded frontend LRU cache**: In `App.tsx`, guard `loadCommitDiff` so it only fires when `commitDetail?.hash === selectedCommitHash` (and clear stale `selectedCommitFile` on hash switch). Add a small pure-TS LRU cache (`frontend/src/lib/lruCache.ts`) for `GetCommitDetail` (e.g. 64 entries keyed by `${repoPath}\0${hash}`) and `GetCommitFileDiff` (e.g. 128 entries keyed by `${repoPath}\0${hash}\0${filePath}\0${oldPath}\0${ignoreWhitespace}\0${forceLoad}`). Clear cache on repo removal if needed; commit entries are immutable by SHA so normal refresh does not invalidate them.
- **Off-main-thread / bounded Shiki highlighting**: Move `highlightDiffHunks` into a Vite module Web Worker (`new Worker(new URL("./highlight.worker.ts", import.meta.url), { type: "module" })`) with request ID cancellation and automatic fallback to main thread if Worker initialization fails. Skip syntax highlighting (render plain + inline word-diff segments) when total diff lines exceed a threshold (e.g. `2500` lines) or a single line exceeds e.g. `2000` chars. Avoid double-tokenizing context lines where possible, or keep old/new passes inside the worker so the main thread stays at 60fps.
- **Virtualize `DiffView` and `CommitDetailPane` file list with `@tanstack/react-virtual`**:
  - `CommitDetailPane.tsx`: Virtualize `commit-files-list` (fixed row height matching `Sidebar.tsx`), update keyboard navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`) to call `virtualizer.scrollToIndex(next, { align: "auto" })` instead of indexing `filesListRef.current?.children[next]`.
  - `DiffView.tsx`: Flatten hunks into a single virtualizable row array (`hunk-header` | `unified-line` | `split-row`), replace `<table>` with semantic flex/grid rows (`div` with fixed-width gutter/marker columns and wrapping `diff-code`), enable dynamic height measurement (`measureElement`) so wrapped lines in unified mode keep accurate scroll heights.
  - Preserve `Cmd+F` search navigation: Map each `matchIndex` to its flattened row index and call `virtualizer.scrollToIndex(rowIndex, { align: "center" })` before highlighting/focusing the active match (so matches outside the current viewport scroll into view reliably even when unmounted).

## Steps

### Phase 1: Backend, Request/Cache, and Worker Highlighting

1. **`internal/git/repo.go` & `internal/git/repo_test.go`**: Consolidate `GetCommitDetail` into a single `git show --first-parent -m --format=...%x1e --raw --numstat -M -z` call and parser; omit `-M` in `GetCommitFileDiff` when not renamed; add tests covering normal, root, merge, rename, binary, and empty commits.
2. **`internal/git/runner.go`, `internal/git/parser.go`, & `internal/git/parser_test.go`**: Add bounded stdout reading (`runGitBounded`) for `!forceLoad` diffs and move the `IsTooLarge` check ahead of `strings.Split` in `ParseUnifiedDiff`; add unit tests for large diff early bailout and `forceLoad=true`.
3. **`frontend/src/lib/lruCache.ts` & `frontend/src/App.tsx`**: Fix the stale-file double `GetCommitFileDiff` on commit switch and add LRU caches for commit details and commit file diffs.
4. **`frontend/src/lib/highlight.worker.ts`, `frontend/src/lib/highlighter.ts`, & `frontend/src/components/DiffView.tsx`**: Offload Shiki highlighting to a Web Worker with monotonic request cancellation and a large-file line-count/line-length cap (keeping `createJavaScriptRegexEngine({ forgiving: true })` and zero WASM assets).

### Phase 2: Virtualization

5. **`frontend/src/components/CommitDetailPane.tsx`**: Virtualize the changed-files list with `useVirtualizer` and update keyboard scrolling to `scrollToIndex`.
6. **`frontend/src/components/DiffView.tsx` & `frontend/src/styles/app.css`**: Virtualize unified and split diff views with `useVirtualizer` (dynamic `measureElement` for wrapped lines), preserve scroll reset on file switch, and update `Cmd+F` match scrolling to use `scrollToIndex` + row index lookup.

### Phase 3: Verification & Plan Outcome

7. Run `cd frontend && pnpm exec tsc --noEmit && pnpm build` and `go test -count=1 ./...`.
8. Manually smoke-test in `wails3 dev` against a large commit (e.g. `4499246` and a repo with 100+ files / 3000+ line diff): verify unified + split modes, wrapped long lines, inline word-diff, `Cmd+F` jumping across offscreen matches, keyboard nav in file list, and instant back-and-forth commit switching.
9. Append `## Outcome` to `docs/plan-large-commit-diff-perf.md`.

## Risks

- **`git show --raw --numstat -z` edge cases**: Empty commits (no diff output after `\x1e`), merge commits (`--first-parent -m`), CJK filenames, and paths containing `\n` or spaces; cover all with Go unit tests.
- **Web Worker bundling with Vite + Wails `embed.FS`**: Ensure `new Worker(new URL(..., import.meta.url), { type: "module" })` builds cleanly into `frontend/dist` and works inside the embedded WKWebView (keep main-thread fallback).
- **Dynamic row measurement jitter in `DiffView` unified wrap mode + `Cmd+F` scroll-to-match timing**: `scrollToIndex` with dynamic heights may need a microtask/rAF check if the target row's measured height shifts slightly.
- **Text selection across virtualized diff rows**: Standard browser limitation when scrolling far past overscan; keep a reasonable `overscan` (e.g. 20–30 rows).

## Outcome

Shipped Phase 1 + Phase 2 (step 8 manual `wails3 dev` smoke test left for the user; see below).

**Backend (`internal/git/`)**
- `repo.go`: `GetCommitDetail` consolidated into one
  `git show --first-parent -m --format=...%x1e --raw --numstat --root -M -z`
  call via new `parseShowRawNumstatZ` (metadata before `\x1e`, raw tokens
  starting with `:`, numstat tokens containing `\t`, rename `R`/`C` consuming
  2 path tokens). `GetCommitFileDiff` passes `-M` only when
  `oldPath != "" && oldPath != filePath`. `GetWorkingFileDiff` /
  `GetCommitFileDiff` use `runGitBounded` when `!forceLoad`.
- `runner.go`: new `runGitBounded` streams stdout (32 KiB chunks), kills the
  child once `maxBytes`/`maxLines` is exceeded, short-circuits on binary
  header markers in the first 16 KiB, and returns truncated output with nil
  error so the caller maps it to `IsTooLarge`/`IsBinary`. Same
  `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `-c core.quotepath=false`,
  `--literal-pathspecs` env as `runGit`.
- `parser.go`: `ParseUnifiedDiff` checks the binary header (only the region
  before the first `@@ `, so a text line mentioning "Binary files" is not
  misflagged) and the `IsTooLarge` budget *before* `string(raw)` +
  `strings.Split`, eliminating multi-MB allocations on the bailout path.
- Tests: `TestGetCommitDetailVariants` (root, normal, rename with stats,
  binary, empty, merge, CJK filename), `TestGetCommitFileDiffBoundedBailout`
  (15000-line file: `IsTooLarge` with `forceLoad=false`, full parse with
  `forceLoad=true`), `TestParseUnifiedDiffBinaryMarkerOnlyInHeader`.
  `go test -count=1 ./...` passes (`internal/git`, `internal/store`).

**Frontend**
- `lib/lruCache.ts` (new): insertion-order `Map` LRU with `invalidatePrefix`.
- `App.tsx`: `commitDetailCache` (64) + `commitFileDiffCache` (128) keyed with
  NUL separators; `loadCommitDetail`/`loadCommitDiff` serve cache hits
  synchronously under the existing sequence guards. Diff effect only fires
  when `commitDetail?.hash === selectedCommitHash`; `onSelectCommit` clears
  the stale file/diff before switching hashes. `handleRemoveRepo` invalidates
  the removed repo's prefix.
- Highlighting: Shiki core extracted to `lib/highlightCore.ts` (budget caps
  `MAX_HIGHLIGHT_LINES=2500`, `MAX_HIGHLIGHT_LINE_LENGTH=2000`, plain +
  word-diff fallback); `lib/highlight.worker.ts` runs it in a module Worker
  with request IDs and main-thread fallback; `lib/highlighter.ts` is a thin
  orchestrator with a synchronous budget pre-check so oversized diffs never
  pay worker cloning or Shiki load. Verified in `dist/`: separate
  `highlight.worker-*.js` chunk, main `index-*.js` references `highlightCore`
  only via dynamic `import()` (fallback path).
- `CommitDetailPane.tsx`: file list virtualized (`useVirtualizer`, fixed 30px
  rows, overscan 20); keyboard nav uses `scrollToIndex`; `.file-row-virtual`
  CSS added.
- `DiffView.tsx` + `app.css`: unified/split tables replaced with virtualized
  flex/div rows (dynamic `measureElement`, `getItemKey` per file so wrapped
  heights never leak across files, overscan 25, estimates 24px header / 18px
  line); `Cmd+F` maps each match to its flattened row and
  `scrollToIndex(row, {align:"center"})`; scroll-reset-on-file-switch preserved.

**Verification**: `pnpm exec tsc --noEmit` clean; `pnpm build` succeeds;
`go test -count=1 ./...` all `ok`. `frontend/bindings` untouched; no
`bin/` or `frontend/dist` commits.

**Deviations from plan**: (1) Shiki logic lives in `highlightCore.ts` shared
by worker + fallback instead of moving `highlightDiffHunks` verbatim into the
worker, keeping the main bundle Shiki-free; budget constants are duplicated in
`highlighter.ts` (marked keep-in-sync) for the zero-import pre-check.
(2) Added per-file `getItemKey` (not in plan) to avoid cross-file height
reuse. (3) Old table CSS (`.diff-table`, etc.) left in place as dead-but-harmless
rather than removed. (4) No rAF re-check after `scrollToIndex` for `Cmd+F`;
the virtualizer corrects estimates when rows measure.

**Skipped / residual risk for the user to know**: (a) Step 8 manual smoke test
was not performed (no headless-browser self-testing): run `wails3 dev`,
open a large commit, and verify unified + split modes, wrapped long lines,
inline word-diff colors, `Cmd+F` jumping to offscreen matches, `↑/↓/Home/End`
in the file list, and instant back-and-forth switching between two large
commits (second visit should be cache-instant). (b) Text selection across rows
far outside the 25-row overscan stays a standard virtualization limitation.
(c) Worker execution inside the embedded WKWebView is covered by the
main-thread fallback, but confirm once in the real `.app` build.
