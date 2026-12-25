# Plan: Migrate GitNap from Wails v3 to MacWebShell

## Goal
Replace Wails v3 in `gitnap` with a clean **Go HTTP core (`gitnap-core`) + React/Vite frontend + native Swift `MacWebShell` host**, eliminating macOS window-drag bugs, removing CGO/Wails dependencies from Go, and enabling direct Chrome DevTools debugging.

## Key Design Decisions & Trade-offs
1. **Go Core as Loopback HTTP Server (`server.go`)**:
   - Exposes `GET /healthz`, `POST /api/rpc/{Method}` for all 22 `GitService` methods, plus `/api/shell/state`, `/api/shell/window-size`, and `/api/shell/open-external`.
   - Protected by `X-MacWebShell-Token` (when `MACWEBSHELL_TOKEN` is set) and CORS allowing `app://localhost` + `127.0.0.1` / `localhost`.
   - Zero Wails/CGO imports in `go.mod`.
2. **Minimal Frontend Churn**:
   - Replace generated `frontend/bindings/gitnap/gitservice.ts` with a lightweight `fetch` client targeting `window.__macwebshell?.backendURL ?? ""` (falling back to Vite `/api` proxy in browser dev mode).
   - `PickRepositoryFolder()` calls `window.__macwebshell.pickFolder(...)` natively.
   - Keep existing `frontend/bindings/gitnap/**/models.ts` type files intact so component imports stay unchanged.
   - Remove `@wailsio/runtime` from `package.json` and `vite.config.ts`, and remove `--wails-draggable` / `.topbar-traffic-guard` / 96px left gutter from `TopBar.tsx` and `app.css`.
3. **Native Swift Host (`macos/`)**:
   - Uses `MacWebShell` (`../../macwebshell` local path during active migration).
   - Native macOS titlebar with `hideTitle: true` and `hideOnClose: true`.
   - Restores persisted window size from `/api/shell/state`, persists resizes via `/api/shell/window-size`, and provides the `Repository` menu (`Open in Terminal`, `Show in Finder`, `Open in Visual Studio Code`, `Open in Remote`) backed by `/api/shell/open-external`.

## Steps
1. Update Go backend: add `server.go` + `server_test.go`, refactor `main.go` and `gitservice.go`, remove Wails-only `menu.go`, drop `wails/v3` from `go.mod`.
2. Update frontend: remove `@wailsio/runtime`, add Vite `/api` proxy, replace `gitservice.ts` with `fetch` + `window.__macwebshell`, clean up `TopBar.tsx` and `app.css`.
3. Add `macos/Package.swift`, `macos/Sources/GitNap/main.swift`, and update `Taskfile.yml` / `scripts/build-macos.sh` to build and package `bin/GitNap.app`.
4. Verify: `go test ./...`, `pnpm test && pnpm run build`, `swift build -c release`, and package + codesign `bin/GitNap.app`.
5. Append `## Outcome` to this plan.

## Risks
- `PickRepositoryFolder()` in plain browser dev mode (outside `MacWebShell`) has no `window.__macwebshell.pickFolder`, so it returns a clear error telling the user to paste the path directly.
- `macos/Package.swift` references `../../macwebshell` locally for now; switch to `https://github.com/roy2100/macwebshell.git` once tagged `v0.1.0`.

## Outcome
- Removed Wails v3 completely from both Go (`go.mod` now has only `lumberjack.v2`, zero CGO) and frontend (`@wailsio/runtime` and Wails Vite plugin removed).
- Added loopback HTTP core (`server.go`, `server_test.go`, refactored `main.go` and `gitservice.go`) with `X-MacWebShell-Token` auth, CORS for `app://localhost` + localhost dev, all 22 `GitService` RPC methods, and `/api/shell/{state,window-size,open-external}`.
- Replaced `frontend/bindings/gitnap/gitservice.ts` with a lightweight `fetch` + `window.__macwebshell.pickFolder` client; removed `--wails-draggable` and `.topbar-traffic-guard` from `TopBar.tsx` and `app.css`.
- Added native Swift `MacWebShell` host (`macos/Package.swift`, `macos/Sources/GitNap/main.swift`) with native titlebar (`hideTitle: true`), hide-on-close, persisted window size restore/save, and the `Repository` menu (`Open in Terminal`, `Show in Finder`, `Open in Visual Studio Code`, `Open in Remote`).
- Added `scripts/build-macos.sh` to build and sign `bin/GitNap.app`.
- Verified: `go test ./...` passed, `pnpm test` (25/25) passed, `pnpm run build` passed, `swift build -c release` (zero warnings) passed, and `bin/GitNap.app` bundled & `codesign --verify` passed.
