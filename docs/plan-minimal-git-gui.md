# Plan: Minimal Local Git GUI (`mygit`) with Wails v3 + React + TypeScript

## Goal
Build a fast, lightweight, read-only local Git GUI modeled after GitHub Desktop for viewing local working tree + staging area diffs (`Changes`) and commit history (`History`) on macOS, using Wails v3 (Go + `git` CLI) and React + TypeScript + Vite.

## Scope
- **In scope**:
  - Multi-repository switcher in dark macOS inset titlebar + `Add Local Repository` modal with native macOS directory picker (`OpenFileDialog` directory mode) + persistent repository list in `<UserConfigDir>/mygit/config.json`.
  - Read-only branch indicator and manual/focus-triggered refresh.
  - `Changes` tab: unified working tree + staging area file list (GitHub Desktop model), file status badges (`M`/`A`/`D`/`R`/`?`) with subtle staged indicator, filter input, and full diff viewer.
  - `History` tab: paginated, virtualized commit list (`@tanstack/react-virtual`), commit search/filter, commit detail header (subject, expandable body, author, copyable short hash, `+X -Y` stats), changed files pane, and diff viewer.
  - Diff viewer: Shiki (`github-light`) syntax highlighting with lazy-loaded languages, Unified & Split views, `Ignore whitespace` toggle via gear popover, dual line numbers, word-level inline diff segments computed in Go, thin trackless scrollbars, and explicit fallback states for binary files, large diffs (with `Load anyway`), mode-only/empty diffs, and empty repos.
  - Keyboard navigation (`↑`/`↓` for lists, `Cmd+R` to refresh, `Escape` to close modals/popovers).
- **Out of scope**:
  - Any mutating Git operations (stage/unstage, commit, push, pull, fetch, checkout, branch switch, stash, discard).
  - GitHub remote/PR/account integration.

## Steps
1. Initialize Git repository and write `docs/plan-minimal-git-gui.md`.
2. Install Wails v3 CLI (`wails3`) and scaffold the Wails v3 React TypeScript template; install `shiki`, `@tanstack/react-virtual`, and `lucide-react`.
3. Implement Go persistence store (`internal/store/store.go` + unit tests).
4. Implement Go Git CLI runner, parsers, and repository queries (`internal/git/types.go`, `runner.go`, `parser.go`, `repo.go` + unit tests).
5. Wire Wails v3 `GitService` and macOS `TitleBarHiddenInset` window (`gitservice.go`, `main.go`) and generate TypeScript bindings.
6. Build React + TypeScript frontend (`tokens.css`, `app.css`, `highlighter.ts`, `TopBar.tsx`, `AddRepoModal.tsx`, `Sidebar.tsx`, `CommitDetailPane.tsx`, `DiffView.tsx`, `App.tsx`).
7. Verify with `go test ./...`, frontend `tsc --noEmit` & `build`, `wails3 build`, update `## Outcome`, and commit.

## Risks / Open Questions
- **Wails v3.1.0 macOS SDK / cgo build**: Verify `wails3 build` and `wails3 generate bindings -ts` succeed in this environment.
- **Git edge cases**: Unborn `HEAD`, root commits, merge commits, renames (`-z`), CJK/space paths, binary files, and oversized diffs must all degrade cleanly without crashing or showing empty failure states.
- **Shiki in `embed.FS`**: Ensure Shiki dynamic language imports bundle cleanly into `frontend/dist` for `embed.FS`.

## Complexity Estimate
Medium

## Outcome
- Implemented `mygit` using Wails v3 (`v3.1.0`), Go `git` CLI wrappers, and a React + TypeScript + Vite frontend modeled on GitHub Desktop's read-only local inspection workflow.
- Backend packages:
  - `internal/store/store.go`: atomic JSON persistence for saved local repositories and active repository selection in `<UserConfigDir>/mygit/config.json`.
  - `internal/git/`: read-only `git` CLI runner (`GIT_OPTIONAL_LOCKS=0`, `-c core.quotepath=false`, `--literal-pathspecs`), unified working tree + index status parsing (`-z`), diff parsing with inline word-level diff `Segments`, binary/size guards (2 MiB / 10,000 lines with `forceLoad` override), and history queries (`--date-order`, merge/root commit diffs).
  - `gitservice.go` & `main.go`: Wails v3 service bindings, native macOS directory picker dialog, and `MacTitleBarHiddenInset` window configuration.
- Frontend (`frontend/src/`):
  - `TopBar` with repository switcher, branch display, and refresh button (`Cmd+R` + focus auto-refresh).
  - `AddRepoModal` with native folder picker (`Choose...`) and validation errors.
  - `Sidebar` with `Changes` (unified working + staged list with status badges and staged dot) and virtualized `History` (`@tanstack/react-virtual` + infinite load-more), filter inputs, and keyboard `ArrowUp`/`ArrowDown` navigation.
  - `CommitDetailPane` and `DiffView` with Shiki (`github-light`) syntax highlighting, Unified and Split views, `Hide whitespace changes` toggle, and binary/large/empty fallback states.
- Deviations from initial plan:
  - Used Shiki's JS regex engine (`createHighlighterCore` + `createJavaScriptRegexEngine`) with lazy language imports so zero WASM files need to be bundled into `embed.FS`.
  - Added `--date-order` to `GetCommits` and `--literal-pathspecs` to `runGit` for deterministic commit ordering and literal handling of bracketed paths (e.g., `[id].tsx`).
  - Set `PACKAGE_MANAGER` default in `Taskfile.yml` to `pnpm` to match `frontend/pnpm-lock.yaml`.
- Verification:
  - `go test -count=1 ./...` passed (`internal/git` and `internal/store`).
  - `cd frontend && pnpm exec tsc --noEmit && pnpm build` passed with zero errors.
  - `wails3 build` succeeded and produced `bin/mygit`.
