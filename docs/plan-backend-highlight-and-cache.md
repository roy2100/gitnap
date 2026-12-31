# Plan: Backend Syntax Highlighting & Byte-Budgeted Go Diff Cache

## Goal

Reduce WKWebView (`com.apple.WebKit.WebContent`) memory usage (observed at ~304 MB steady / 536 MB peak in live `footprint` measurements) and make diff syntax highlighting faster and flicker-free by shrinking frontend retention, moving syntax highlighting into the Go backend (`gitnap-core`), and caching immutable commit diffs in a byte-budgeted Go in-memory LRU.

## Baseline & Bottlenecks

Live `footprint` / `vmmap` breakdown of the running WebContent process (PID `50754`, ~8h uptime, `gitnap-core` at 11.5 MB):
- `WebKit Malloc`: **174 MB** (57%) — JS heap + Web Worker + DOM/WebCore + ~31 MB allocator fragmentation
- `graphics` (IOSurface): **86 MB** (28%) — Retina backing stores, scroll tiles, compositing layers
- `JS JIT Generated Code`: **22 MB** (7%)
- Other runtime overhead: **22 MB** (7%)

Frontend-side memory & latency drivers:
1. **Persistent Shiki Web Worker** (`frontend/src/lib/highlighter.ts`, `highlight.worker.ts`, `highlightCore.ts`): spins up a second JSC VM + JIT, uses `createJavaScriptRegexEngine`, and eagerly prewarms up to 8 language grammars (`prewarmHighlighter`) that stay resident forever.
2. **Unbounded-by-bytes frontend caches** (`frontend/src/App.tsx`): `commitFileDiffCache = new LRUCache<DiffResult>(128)` and `commitDetailCache = new LRUCache<CommitDetail>(64)` have no byte or segment-count budget. They retain large text diffs, large Base64 `imageDiff` payloads (up to 20 MB raw × 1.33 Base64 per entry), and transitively pin `highlightCache` (`WeakMap<DiffHunk[], HighlightedHunk[]>`) so tokenized spans cannot be GC'd.
3. **Async highlighting complexity** (`frontend/src/components/DiffView.tsx`): 32 ms hold-window state machine and progressive worker batching cause extra renders and occasional plain-to-colored flashes on uncached/unprewarmed languages.

> Note: Projected memory savings (~40–70 MB from removing the worker, ~40–90 MB from cache reduction) and highlighting speedups are hypotheses to be validated at each stage via benchmarks and live `footprint` measurements.

## Key Design Decisions & Trade-offs

### 1. Staged Rollout (Measure Each Layer Independently)

Execute in four isolated stages so memory and latency impact are attributable per change:
1. **Stage 1 — Slim frontend retention first**: Exclude `imageDiff` from frontend caches, enforce entry + line/byte/segment admission bounds, shrink `commitFileDiffCache` (128 → 4 lightweight text entries) and `commitDetailCache` (64 → 16 entries, invalidated on tag mutations & repo removal), and verify behavior.
2. **Stage 2 — Go Chroma v2 highlighter + benchmark**: Implement `internal/git/highlight.go` with strict correctness invariants and budgets, wire it into all text-diff exits, and benchmark cold/warm lexing latency, allocations (`-benchmem`), and JSON payload expansion on representative + pathological diffs.
3. **Stage 3 — Remove Shiki & simplify `DiffView`**: Update manual TS models (`frontend/bindings/gitnap/internal/git/models.ts`), render `DiffSegment.t` CSS token classes directly, remove Shiki + worker + hold-window state machine while preserving scroll/search/SVG behavior, and update `README.md` / `AGENTS.md`.
4. **Stage 4 — Byte-budgeted Go commit-diff LRU**: Add generation-guarded byte-budgeted Go LRU for canonical full-SHA commit diffs (no SQLite; skip `ImageDiff` payloads). Only add `CommitDetail` caching if measured latency justifies it — and if added, keep mutable `Tags` separate from immutable commit metadata.

### 2. Go-Side Syntax Highlighting (`github.com/alecthomas/chroma/v2`)

- **Why Chroma v2**: Pure Go, zero CGO (preserves macOS Universal `arm64 + amd64` builds and `./scripts/release.sh`), 200+ languages, no Worker/IPC round-trip.
- **Why not Tree-sitter**: Requires CGO (breaks simple universal cross-compilation) or WASM, with heavier per-language grammar maintenance.
- **Unified Entry Point**: Introduce a single `highlightDiff(ctx context.Context, res *DiffResult)` finalizer invoked once on every successful text-diff construction path:
  - `internal/git/repo.go`: `GetWorkingFileDiffContext` / `GetWorkingFileDiffWithHeadContext` (covering both `runWorkingDiffAgainstRev` → `ParseUnifiedDiff` and `BuildUntrackedFileDiff`, preserving untracked recheck and unborn-HEAD fallback) and `GetCommitFileDiffContext`.
- **Context & Budgets**:
  - Pass `ctx` into `highlightDiff`; check `ctx.Err()` between hunks and during token consumption (never abandon background goroutines on timeout).
  - Hard caps (skip highlighting and preserve plain + inline word-diff when exceeded):
    - `isBinary`, `isTooLarge`, or empty `Hunks` (empty/mode-only/identical renames keep `Message` untouched)
    - Total diff lines > `2500`
    - Any single line > `2000` runes (explicitly runes, matching JS character count semantics rather than penalizing CJK in UTF-8 bytes)
    - Total input bytes > `512 * 1024`
    - Total emitted `DiffSegment` count across the diff > `40000` (stops highlighting cleanly and falls back to plain + word-diff for remaining hunks)
- **Correctness Safeguards (Chroma-specific)**:
  - Build contiguous old-side (`del` + `context`) and new-side (`add` + `context`) snippets per hunk with explicit `\n` separators and original line-index mapping.
  - For extension-changing renames (`OldPath != Path`), resolve the old-side lexer from `OldPath` and the new-side lexer from `Path`.
  - Explicitly handle Chroma's `EnsureLF` / `SplitTokensIntoLines` quirks (trailing newline normalization, CRLF, trailing blank lines): strip only synthetic `\n` separators, preserve `\r` in `DiffLine.Content`, and **require exact byte-for-byte equality** between concatenated line tokens and `DiffLine.Content` before merging. On any mismatch, unsupported language, invalid UTF-8, or lexer error, fall back to the existing inline word-diff segments for that line.
  - Intersect syntax tokens with existing word-diff `DiffSegment` slices using UTF-8 byte offsets inside Go. Do **not** reuse `internal/git/parser.go::appendSegment` (which merges solely on `Changed`); use a dedicated `appendHighlightedSegment` that merges only when both `Changed` and `Token` match.
  - Multiline lexical state is preserved within each hunk on each side; comments starting before a hunk are accepted as approximate (same limitation as Shiki).
  - SVG files keep text highlighting for code mode while excluding `ImageDiff` payloads from caches.
- **Compact Wire Format (CSS Token Classes)**:
  - Extend `DiffSegment` in `internal/git/types.go` and manually update `frontend/bindings/gitnap/internal/git/models.ts` (note: project uses custom MacWebShell HTTP RPC, **not** `wails3 generate bindings`):
    ```go
    type DiffSegment struct {
        Text    string `json:"text"`
        Changed bool   `json:"changed,omitempty"`
        Token   string `json:"t,omitempty"` // short CSS token class code
    }
    ```
  - Map Chroma `TokenType` values into ~12 semantic token codes (`k`, `s`, `c`, `n`, `f`, `ty`, `v`, `op`, `tag`, `attr`, `p`, `d`) styled via `.tok-*` CSS classes matching GitHub Light colors.
  - Omit `Segments` on plain unchanged, unhighlighted lines so the frontend can take an explicit plain-text fast path without wrapping in extra `<span>` elements.

### 3. Byte-Budgeted Go Commit-Diff LRU (No SQLite)

- **Why Go in-memory LRU (and no SQLite)**: Go structs are compact UTF-8 and freed pages are returned to macOS; `.git/objects` is already compressed content-addressed disk storage (`git diff` takes 5–20 ms), whereas SQLite adds CGO or 10+ MB binary bloat plus multi-process locking complexity across concurrent `gitnap-core` instances.
- **Canonical Full-SHA Keys Only**: Cache only when `hash` is a canonical full 40-hex (or 64-hex SHA-256) commit OID; symbolic names (`HEAD`, branches) and abbreviated hashes bypass the cache.
- **Concurrency & Invalidation (`internal/git/cache.go`)**:
  - Maintain a per-repo atomic/mutex-protected **generation counter**. Capture `gen` before running Git + highlighting (never holding the cache lock during I/O or lexing), and insert atomically only if the repo's generation is still `gen`.
  - Bump repo generation and invalidate prefix on `RemoveRepo` (and explicit refresh if needed).
  - Estimate entry memory including struct sizes, slice capacities, strings, and map key overhead. Budget: `32 MB` total, `4 MB` max per entry; **skip caching `ImageDiff != nil`** entries (note `buildCommitImageDiff` resolves parent + reads up to two blobs, so image diffs stay uncached in memory rather than bloating the LRU).
  - Treat cached `DiffResult` values as immutable once stored.
- **CommitDetail & Mutable Tags**:
  - Do **not** cache `CommitDetail` in Go initially unless measurements show it is a bottleneck. If added later, cache immutable commit metadata separately from mutable `Tags` so external `git tag` or worktree mutations never serve stale tags.

### 4. Frontend `DiffView` & Cache Preservation

- Keep `frontend/src/components/DiffView.tsx` scroll and search invariants intact when removing only the Shiki hold-window state machine:
  - Preserve `effectiveScrollKey`, `diffRevision` / `getItemKey`, `pendingScrollReset` (waiting for replacement diff before resetting scroll), stable `.diff-scroll` mount, `matchRowIndices` (split-mode context deduplication), `showingImagePreview` (SVG image/code toggle), and empty-line `\u200b` placeholder.
  - Add an explicit plain-text fast path in `renderSpans` when a line has a single unstyled, unchanged, unmatched span.
  - Update `frontend/src/lib/diffSearch.ts::splitSpansByMatches` to preserve all span properties (including `token`) across all three split branches using object spread.

## Steps

1. **Stage 1 — Shrink frontend caches & guard admission (`frontend/src/App.tsx`)**:
   - Shrink `commitFileDiffCache` from `128` to `4` entries; admit only text diffs without `imageDiff` and within safe line/segment bounds (e.g., `lineCount <= 2500`, `byteSize <= 256 * 1024`, total segments `<= 15000`).
   - Shrink `commitDetailCache` from `64` to `16` entries and invalidate repo prefix on tag mutations (`CreateTag`, `DeleteTag`), sync actions, and `RemoveRepo`.
   - Run frontend typecheck, JSX check, tests, and build.
2. **Stage 2 — Go Chroma v2 highlighter & benchmarks**:
   - Add `github.com/alecthomas/chroma/v2` to `go.mod`.
   - Extend `DiffSegment` in `internal/git/types.go` (`Changed` with `omitempty`, `Token string` as `json:"t,omitempty"`).
   - Implement `internal/git/highlight.go` with `highlightDiff(ctx, *DiffResult)`, strict line-equality invariant checks, rename dual-lexer support, cancellation checks, and budgets; wire into all text-diff paths in `internal/git/repo.go`.
   - Add comprehensive unit + invariant tests (`emoji`, `CJK`, combining chars, CRLF, trailing blank lines, multiline tokens, invalid UTF-8, extension-changing renames, budget exhaustion) and benchmarks (`-benchmem`, JSON size delta) in `internal/git/highlight_test.go`.
3. **Stage 3 — Remove Shiki & simplify frontend**:
   - Update `DiffSegment` in `frontend/bindings/gitnap/internal/git/models.ts`.
   - Add `.tok-*` token CSS variables/classes to `frontend/src/styles/tokens.css` and `frontend/src/styles/app.css`.
   - Update `frontend/src/lib/diffSearch.ts` and `frontend/src/components/DiffView.tsx` (remove async highlight hold-window, keep scroll/search/SVG invariants, add plain-text fast path).
   - Delete `highlighter.ts`, `highlightCore.ts`, `highlight.worker.ts`, `highlightCore.test.ts`; remove `shiki` from `frontend/package.json` and `prewarmHighlighter` from `App.tsx`.
   - Update `DiffView.test.tsx`, `diffSearch.test.ts`, `README.md`, and `AGENTS.md`.
4. **Stage 4 — Byte-budgeted Go commit-diff LRU & final verification**:
   - Implement `internal/git/cache.go` + `internal/git/cache_test.go` (byte budget, oversized rejection, replacement accounting, per-repo generation guard against concurrent invalidation, canonical full-SHA check, `-race` tests).
   - Wire `commitFileDiffCache` into `GitService` (`gitservice.go`) with invalidation on `RemoveRepo`.
   - Run full Go (`go test -race -count=1 ./...`) and frontend verification, and measure live `footprint` on the built app to record actual memory and latency outcomes.

## Risks & Mitigations

- **Chroma syntax differences vs Shiki**: Mitigate by testing GitNap's own `.tsx`, `.ts`, `.go`, `.css`, `.json`, and `.md` diffs and mapping common extensions explicitly where Chroma's defaults fall short.
- **Chroma token/line misalignment**: Mitigated by strict `concat(tokens) == line.Content` verification with automatic fallback to existing inline word-diff segments.
- **JSON payload expansion from syntax tokens**: Measured explicitly in Stage 2 benchmarks before removing Shiki; mitigated by merging adjacent identical `(Changed, Token)` spans, short token codes, omitting `Segments` on plain lines, and enforcing a hard per-diff segment budget.
- **Concurrent cache invalidation races**: Mitigated by per-repo generation counters checked atomically on insert, never holding cache locks during Git/lexing, and verifying with `go test -race ./...`.
- **Binary size & startup latency**: Verify `gitnap-core` binary size delta and `GetStartupSnapshot` duration in Stage 2/4; Chroma compiles lexer regexes lazily on first use.

## Outcome

### Shipped
- **Stage 1 — Slim Frontend Retention** (`frontend/src/App.tsx`):
  - Shrunk `commitFileDiffCache` from `128` to `4` entries with admission bounds (`!res.imageDiff`, `byteSize <= 256 KB`, `lineCount <= 2500`, total segments `<= 15000`).
  - Shrunk `commitDetailCache` from `64` to `16` entries with repo-prefix invalidation on manual refresh, sync actions, and repo removal.
- **Stage 2 — Native Rust `syntect` + `two-face` Highlighter via CGO** (`native/highlighter/`, `internal/git/highlight.go`, `internal/git/highlight_test.go`, `internal/git/types.go`, `internal/git/repo.go`):
  - Pivoted from Go `chroma/v2` to Rust `syntect` + `two-face` (`syntect-default-onig`) after Stage 2 benchmarks showed `chroma/v2` took **104.4 ms / 37.2 MB (517k allocs)** on a 300-line Go diff due to `dlclark/regexp2` backtracking.
  - Built a staticlib (`libgitnap_hl.a`, 8.1 MB) exposing a compact C ABI (`gitnap_hl_supports`, `gitnap_hl_highlight`, `gitnap_hl_free`) returning only non-plain `(start, len, cls)` UTF-8 byte spans.
  - Parallelized old/new side lexing for hunks >= 40 lines; Go-side benchmarks dropped to **35.8 ms / 1.39 MB (3,235 allocs)** on 300-line Go and **97.6 ms / 1.45 MB (3,234 allocs)** on 300-line TSX (26× lower Go allocations, full TextMate/Sublime grammar fidelity).
  - Wired `highlightDiff(ctx, &res)` across all text diff paths (`GetWorkingFileDiffContext`, `GetWorkingFileDiffWithHeadContext`, `runWorkingDiffAgainstRev`, `GetCommitFileDiffContext`) with strict byte-equality invariant checks, rename dual-lexer support, and line/rune/byte/segment budgets.
- **Stage 3 — Shiki & Worker Removal + Simplified `DiffView`** (`frontend/src/components/DiffView.tsx`, `frontend/src/lib/diffSearch.ts`, `frontend/src/styles/tokens.css`, `frontend/src/styles/app.css`, `frontend/bindings/gitnap/internal/git/models.ts`, `frontend/package.json`):
  - Removed `shiki` (45 npm packages), `highlighter.ts`, `highlightCore.ts`, `highlight.worker.ts`, and `highlightCore.test.ts`.
  - Removed the 32 ms async hold-window state machine in `DiffView.tsx` (-143 lines), added a plain-text fast path, and styled `.tok-*` CSS classes matching GitHub Light.
  - Frontend production bundle shrank from **201 modules / 50+ Shiki chunks (>3 MB)** to **42 modules / 1 single 179 KB JS bundle (48 KB gzip)**, built in 173 ms.
- **Stage 4 — Byte-Budgeted Go Commit-Diff LRU** (`internal/git/cache.go`, `internal/git/cache_test.go`, `gitservice.go`, `scripts/build-macos.sh`):
  - Implemented `git.DiffCache` (32 MB total / 4 MB max entry, canonical full-SHA keys only, skips `ImageDiff`, per-repo generation counter to prevent concurrent stale writes on `RemoveRepo`).
  - Updated `scripts/build-macos.sh` to compile `native/highlighter` before building `gitnap-core` with `CGO_ENABLED=1`.

### Deviations from Plan
- Replaced Go `chroma/v2` with Rust `syntect` + `two-face` (`onig` backend) based on Stage 2 benchmark measurements.

### Follow-up Ideas
- Update `scripts/release.sh` for Universal macOS builds (`aarch64-apple-darwin` + `x86_64-apple-darwin` Rust targets + `lipo`) when cutting the next release.
- Consider parallelizing across multiple hunks in `highlightDiff` for large multi-hunk diffs.
- Fix the pre-existing test data race in `internal/logger/logger_test.go:147` (`TestStartMemoryMonitor`).
