<div align="center">
  <img src="build/appicon.png" alt="GitNap App Icon" width="96" height="96" />
  <h1>GitNap</h1>
  <p><strong>A fast, minimal local Git GUI for macOS — without the Electron tax.</strong></p>
  <p>
    Built with <a href="https://v3.wails.io/">Wails v3</a> (Go + native WebKit) and React + TypeScript.<br />
    Inspect local changes, review syntax-highlighted diffs, browse commit history, and track cross-repo activity.
  </p>

  <p>
    <a href="https://github.com/roy2100/gitnap/releases">
      <img src="https://img.shields.io/github/v/release/roy2100/gitnap?style=flat-square&label=Release&color=2f6feb" alt="Latest Release" />
    </a>
    <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%26%20Intel-000000?style=flat-square&logo=apple&logoColor=white" alt="macOS Universal" />
    <img src="https://img.shields.io/badge/Built%20with-Wails%20v3%20%2B%20Go-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Wails v3 and Go" />
    <a href="LICENSE">
      <img src="https://img.shields.io/github/license/roy2100/gitnap?style=flat-square" alt="MIT License" />
    </a>
  </p>

  <p>
    <a href="#installation">Installation</a> ·
    <a href="#features">Features</a> ·
    <a href="#development">Development</a> ·
    <a href="#project-layout">Project Layout</a>
  </p>
</div>

<p align="center">
  <img src="docs/images/history-diff.png" alt="GitNap History and Diff View on macOS" width="100%" />
</p>

---

## Why GitNap?

GitNap is designed for developers who want a clean, responsive macOS desktop companion for everyday Git inspection and workflows—without spinning up a heavy Chromium runtime.

- **Native macOS feel**: Inset traffic-light titlebar, native folder picker, `Cmd+R` / window-focus auto-refresh, and keyboard navigation (`↑` / `↓`, `Escape`).
- **Non-invasive by default**: All read queries (`status`, `log`, `diff`, `for-each-ref`, `rev-list`) run with `GIT_OPTIONAL_LOCKS=0`, so inspecting a repository never locks `.git/index` or mutates repository state.
- **Cross-repo visibility**: Switch between local repositories in one click, or open **Activity** to see your contribution heatmap and commit timeline across all configured repos.

<p align="center">
  <img src="docs/images/activity-contributions.png" alt="GitNap Cross-Repository Activity and Contributions Heatmap" width="100%" />
</p>

---

## Features

### Everyday Git Workflows
- **Multi-repository switcher**: Add local repositories via the native macOS folder picker (`Choose...`) or path input, persisted in `<UserConfigDir>/gitnap/config.json`.
- **Unified `Changes` view & Commit**: Inspect working tree and staged changes relative to `HEAD` with status badges (`M`, `A`, `D`, `R`, `C`, `?`, `U`), live filename filtering, and selective file commits.
- **Branch management & Remote sync**: Switch or delete local branches, run `Fetch` / `Pull` / `Push`, and jump straight to the remote repository in your browser (`Open in Remote`).

### Fast History & Activity
- **Virtualized `History` view**: Smoothly scroll large commit histories powered by `@tanstack/react-virtual`, with incremental pagination, commit message search, expandable commit body, copyable full SHA, and `+X -Y` file stats.
- **Cross-repo `Activity` view**: Yearly contribution heatmap, streak & busiest-day metrics, repository/author filters, and a day-by-day or repo-by-repo commit timeline.

### Rich Diff Viewer
- **Unified & Split modes**: Side-by-side or unified code diffs with lazy-loaded Shiki syntax highlighting (`github-light`, zero WASM).
- **Word-level inline diffs**: Inline token-change highlights computed in Go.
- **Visual image diffs**: `2-up`, `Swipe`, and `Onion` comparison modes for modified image assets.
- **Safe defaults**: Hide whitespace changes (`-w`) toggle and explicit fallbacks for binary, mode-only, and oversized diffs (`> 2 MiB` or `> 10,000` lines, with `Load anyway`).

---

## Installation

### Download Release (macOS Universal)

1. Download the latest Universal `.dmg` (or `.zip`) for **Apple Silicon & Intel** from [GitHub Releases](https://github.com/roy2100/gitnap/releases).
2. Open the disk image and drag **`GitNap.app`** into `/Applications`.
3. Because release builds are ad-hoc signed (not notarized with an Apple Developer ID), macOS Gatekeeper may block the first launch. Clear the quarantine attribute once:

```bash
xattr -cr /Applications/GitNap.app
```

---

## Development

### Prerequisites

- **macOS** (with Xcode Command Line Tools for cgo)
- **Go** `1.26+`
- **Node.js** + `pnpm`
- **`git`** CLI
- **Wails v3 CLI** (`v3.1.0`):

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@latest
```

### Build & Run

Ensure `$(go env GOPATH)/bin` is on your `PATH`.

```bash
# Install frontend dependencies
cd frontend && pnpm install && cd ..

# Run in development mode (hot-reload Vite + Go rebuild)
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

---

## Project Layout

```text
.
├── main.go                 # Wails v3 app & macOS inset titlebar window
├── gitservice.go           # Wails service bindings for frontend RPC
├── menu.go                 # macOS application menu & shortcuts
├── open_external.go        # Open repository in external apps / remote URL
├── internal/
│   ├── git/                # git CLI runner, parsers, branch/commit/sync/activity & tests
│   ├── logger/             # Structured slog NDJSON rolling logs
│   └── store/              # Atomic JSON repository list persistence & tests
├── frontend/
│   ├── bindings/           # Auto-generated Wails v3 TypeScript bindings
│   └── src/
│       ├── App.tsx         # Main application state & refresh coordination
│       ├── components/     # TopBar, Sidebar, DiffView, ImageDiffView, ContributionsView, Modals
│       ├── lib/            # Shiki highlighter & span merger
│       └── styles/         # Design tokens & light theme styles
├── scripts/                # macOS install & universal release scripts
└── docs/                   # Design plans & README screenshots
```

---

## License

[MIT](LICENSE)
