# GitNap

A minimal local Git GUI for macOS inspired by GitHub Desktop — built with **Wails v3** (Go + `git` CLI) and **React + TypeScript**.

Designed for quickly inspecting local changes, reviewing diffs (code and images), browsing commit history, and handling everyday Git workflows without the weight of an Electron app.

## Features

- **Multi-repository switcher**: Add local Git repositories via native macOS folder picker (`Choose...`) or path input, persisted in `<UserConfigDir>/gitnap/config.json`.
- **Unified `Changes` view & Commit workflow**: Combines working tree and staging area changes relative to `HEAD`, with status badges (`M`, `A`, `D`, `R`, `C`, `?`, `U`), live filename filtering, and selective file commits.
- **Branch management & Remote sync**: Switch or delete local branches, run `Fetch` / `Pull` / `Push`, and jump directly to the repository's remote URL in your browser (`Open in Remote`).
- **Virtualized `History` view**: Smoothly scrolls large commit histories with `@tanstack/react-virtual`, incremental pagination, commit message search, expandable commit body, copyable full SHA, and `+X -Y` file stats.
- **Rich Diff Viewer**:
  - **Unified** and **Split** side-by-side diff modes.
  - **Syntax highlighting** via Shiki (`github-light`, lazy-loaded per language, zero WASM).
  - **Word-level inline diff highlights** computed in Go.
  - **Image preview & visual diff modes**: `2-up`, `Swipe`, and `Onion` comparison for modified image assets.
  - **Hide whitespace changes** toggle (`-w`) and explicit fallbacks for binary, mode-only, and oversized diffs (`> 2 MiB` or `> 10,000` lines, with `Load anyway`).
- **Non-invasive inspection**: All read queries (`status`, `log`, `diff`, `for-each-ref`, `rev-list`) run with `GIT_OPTIONAL_LOCKS=0` so inspection never locks `.git/index` or mutates repository state.
- **Desktop ergonomics**: `Cmd+R` / window-focus auto-refresh, `↑`/`↓` list navigation, and `Escape` to dismiss popovers/modals.

## Installation (macOS)

Download the latest Universal `.dmg` (or `.zip`) for Apple Silicon & Intel from [GitHub Releases](https://github.com/roy2100/gitnap/releases), open it, and drag `GitNap.app` into `/Applications`.

Because release builds are ad-hoc signed (not notarized with an Apple Developer ID), macOS Gatekeeper may block the first launch. Remove the quarantine attribute and open it normally:

```bash
xattr -cr /Applications/GitNap.app
```

## Development & Build

### Prerequisites

- macOS (with Xcode Command Line Tools for cgo)
- Go `1.26+`
- Node.js + `pnpm`
- `git` CLI
- Wails v3 CLI (`v3.1.0`):
  ```bash
  go install github.com/wailsapp/wails/v3/cmd/wails3@latest
  ```

### Commands

Ensure `$(go env GOPATH)/bin` is on your `PATH`.

```bash
# Install frontend dependencies
cd frontend && pnpm install && cd ..

# Run in development mode (hot-reload)
wails3 dev

# Typecheck & build frontend + run Go unit tests
cd frontend && pnpm exec tsc --noEmit && pnpm build && cd ..
go test -count=1 ./...

# Build production binary (bin/GitNap) or macOS .app bundle (bin/GitNap.app)
wails3 build
wails3 package

# Build and install GitNap.app into /Applications (pass --user for ~/Applications)
./scripts/install-macos.sh
```

## Project Layout

```text
.
├── main.go                 # Wails v3 app & macOS inset titlebar window
├── gitservice.go           # Wails service bindings for frontend RPC
├── menu.go                 # macOS application menu & shortcuts
├── open_external.go        # Open repository in external apps / remote URL
├── internal/
│   ├── git/                # git CLI runner, parsers, branch/commit/sync operations & tests
│   ├── logger/             # Structured slog NDJSON rolling logs
│   └── store/              # Atomic JSON repository list persistence & tests
├── frontend/
│   ├── bindings/           # Auto-generated Wails v3 TypeScript bindings
│   └── src/
│       ├── App.tsx         # Main application state & refresh coordination
│       ├── components/     # TopBar, Sidebar, DiffView, ImageDiffView, CommitDetailPane, Modals
│       ├── lib/            # Shiki highlighter & span merger
│       └── styles/         # Design tokens & light theme styles
├── scripts/                # macOS install & universal release scripts
└── docs/                   # Design & implementation plans
```

## License

[MIT](LICENSE)
