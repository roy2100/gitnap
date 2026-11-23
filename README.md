# mygit

A minimal, read-only local Git GUI for macOS inspired by GitHub Desktop — built with **Wails v3** (Go + `git` CLI) and **React + TypeScript**.

Designed for quickly inspecting local working tree + staging area diffs (`Changes`) and browsing commit history (`History`) without the weight of a full Git client.

## Features

- **Multi-repository switcher**: Add local Git repositories via native macOS folder picker (`Choose...`) or path input, persisted in `<UserConfigDir>/mygit/config.json`.
- **Unified `Changes` view**: Combines working tree and staging area changes relative to `HEAD` (matching GitHub Desktop), with file status badges (`M`, `A`, `D`, `R`, `C`, `?`, `U`), a staged indicator dot, and live filename filtering.
- **Virtualized `History` view**: Smoothly scrolls large commit histories with `@tanstack/react-virtual`, incremental pagination, commit message search, expandable commit body, copyable full SHA, and `+X -Y` file stats.
- **Rich Diff Viewer**:
  - **Unified** and **Split** side-by-side diff modes.
  - **Syntax highlighting** via Shiki (`github-light`, lazy-loaded per language, zero WASM).
  - **Word-level inline diff highlights** computed in Go.
  - **Hide whitespace changes** toggle (`-w`) via the diff header settings menu.
  - Explicit fallback states for binary files, empty/mode-only diffs, and oversized diffs (`> 2 MiB` or `> 10,000` lines, with `Load anyway`).
- **Ergonomic desktop shortcuts**: `Cmd+R` / focus auto-refresh, `↑`/`↓` list navigation, and `Escape` to dismiss popovers/modals.
- **Strictly read-only**: Never mutates `.git/index`, branches, commits, or working tree files (`GIT_OPTIONAL_LOCKS=0`).

## Prerequisites

- macOS (with Xcode Command Line Tools for cgo)
- Go `1.26+`
- Node.js + `pnpm`
- `git` CLI
- Wails v3 CLI (`v3.1.0`):
  ```bash
  go install github.com/wailsapp/wails/v3/cmd/wails3@latest
  ```

## Development & Build

Ensure `$(go env GOPATH)/bin` is in your `PATH`.

```bash
# Install frontend dependencies
cd frontend && pnpm install && cd ..

# Run in development mode (hot-reload)
wails3 dev

# Typecheck & build frontend + run Go unit tests
cd frontend && pnpm exec tsc --noEmit && pnpm build && cd ..
go test -count=1 ./...

# Build production binary (bin/mygit) or macOS .app bundle (bin/mygit.app)
wails3 build
wails3 package

# Build and install mygit.app into /Applications (pass --user for ~/Applications)
./scripts/install-macos.sh
```

## Project Layout

```text
.
├── main.go                 # Wails v3 app & macOS inset titlebar window
├── gitservice.go           # Wails service bindings for frontend RPC
├── internal/
│   ├── git/                # git CLI runner, status/diff/commit parsers & tests
│   └── store/              # Atomic JSON repository list persistence & tests
├── frontend/
│   ├── bindings/           # Auto-generated Wails v3 TypeScript bindings
│   └── src/
│       ├── App.tsx         # Main application state & refresh coordination
│       ├── components/     # TopBar, Sidebar, DiffView, CommitDetailPane, AddRepoModal
│       ├── lib/            # Shiki highlighter & span merger
│       └── styles/         # Design tokens & GitHub Desktop-inspired light theme
└── docs/                   # Implementation plans
```
