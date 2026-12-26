# Plan: Replace React with underreact in GitNap Frontend

## Goal

Replace React (`react`, `react-dom`, `@vitejs/plugin-react`, `lucide-react`, `@tanstack/react-virtual`) in `gitnap/frontend` with `underreact` — a zero-dependency, zero-VDOM, Go-style TSX framework — while preserving 100% of existing UI behavior, visual styling, keyboard shortcuts, virtualization performance, Shiki highlighting, and Wails v3 integration.

## Key Design Decisions & Trade-offs

1. **Vendor `underreact` directly into `frontend/src/vendor/underreact/`**
   - Follows `underreact`'s recommended integration for Wails desktop apps.
   - Keeps CI and `./scripts/release.sh` builds self-contained without requiring private/GitHub dependency resolution.
   - Copy `scripts/check-underreact.ts` into `frontend/scripts/check-underreact.ts` and wire `pnpm run check:jsx` to guard against bare `.get()` in JSX.

2. **Replace `lucide-react` with zero-dep `frontend/src/components/Icons.tsx`**
   - GitNap uses 26 Lucide icons. Extracting their exact SVG node definitions into lightweight `underreact` SVG components eliminates `lucide-react` completely while preserving pixel-identical icons and standard kebab-case SVG attributes (`stroke-width`, `stroke-linecap`, `stroke-linejoin`).

3. **Replace `@tanstack/react-virtual` with `@tanstack/virtual-core` + `frontend/src/lib/virtualizer.ts`**
   - `@tanstack/react-virtual` is a thin React wrapper around `@tanstack/virtual-core`.
   - Writing a ~70-line `createVirtualizer(optionsGetter, ctx)` adapter bridges `Virtualizer` to `underreact` signals and `ctx.defer`, keeping identical virtualization behavior for History commits, Commit changed files, and Unified/Split Diff tables.

4. **Signal-first component props & explicit `ctx` lifecycles**
   - Because `underreact` components execute once on mount, reactive props are passed as `ReadonlySignal<T>` (or reactive getters) rather than relying on parent re-renders.
   - All `window`/`document` listeners, timers, `ResizeObserver`s, and Shiki highlight subscriptions register cleanup via `ctx.defer` or `ctx.watch`'s `onCleanup`.
   - Text `<input>` and `<textarea>` use `onInput` (live updates); checkboxes and range sliders use `onChange`/`onInput`; style objects always include explicit CSS units (`"${width}px"`).
   - `main.tsx` clears the static `.boot-shell` (`root.replaceChildren()`) before calling `mount(root, App)`.

## Steps

1. Vendor `underreact` source and JSX checker script; update `package.json`, `tsconfig.json`, `vite.config.ts`, and `main.tsx`.
2. Extract the 26 Lucide icon definitions into `src/components/Icons.tsx` and implement `src/lib/virtualizer.ts` on top of `@tanstack/virtual-core`.
3. Migrate `StatusBadge.tsx`, `AddRepoModal.tsx`, `DeleteBranchModal.tsx`, and `TopBar.tsx`.
4. Migrate `ImageDiffView.tsx`, `DiffView.tsx`, `CommitDetailPane.tsx`, and `Sidebar.tsx`.
5. Migrate `ContributionsView.tsx` and `App.tsx`.
6. Run `pnpm exec tsc --noEmit`, `pnpm run check:jsx`, `pnpm test`, `pnpm build`, and `go test -count=1 ./...`; update `AGENTS.md` and record the outcome.

## Risks

- **Virtualizer measurement in `DiffView` (`measureElement`)**: Table rows (`<tr>`) pass `ref={measureRef}` and `data-index={index}`. Because `underreact` does not unmount/remount unchanged `<For>` items unless keyed properly, row keys must include scrollKey/viewMode/index and call `measureElement` on mount.
- **Boot shell clearing**: `underreact`'s `mount()` appends to `#root` without clearing children; `main.tsx` must clear `#root` first.
- **DOM event differences**: `e.nativeEvent.isComposing` in React becomes native `e.isComposing` in `underreact`; `onDoubleClick` becomes `onDblClick`; `colSpan` becomes `colspan`; `htmlFor` is supported by `underreact`.

## Outcome

- **Shipped**: Replaced `react`, `react-dom`, `@vitejs/plugin-react`, `lucide-react`, and `@tanstack/react-virtual` across all 10 components and `App.tsx` with vendored `underreact` (`frontend/src/vendor/underreact/`), a zero-dependency 26-icon SVG module (`frontend/src/components/Icons.tsx`), and a thin `@tanstack/virtual-core` signal adapter (`frontend/src/lib/virtualizer.ts`).
- **Deviations from plan**:
  - Added `onLoad`/`onError` to `HTMLImageAttributes` and `colspan`/`rowspan` to `HTMLTableCellAttributes` in the vendored `jsx-runtime.ts` so `ImageDiffView` and `DiffView` typecheck cleanly under strict mode without casts.
- **Verification**:
  - `pnpm run typecheck` (`tsc --noEmit`): passed with 0 errors.
  - `pnpm run check:jsx` (`node scripts/check-underreact.ts src`): passed with 0 bare `.get()` diagnostics.
  - `pnpm test` (`vitest run`): 4 test files, 25 tests passed.
  - `pnpm build`: production build succeeded in 454ms (main entry `index-*.js`: 150.91 kB / 42.18 kB gzip).
  - `go test -count=1 ./...`: all 4 Go packages passed with embedded `frontend/dist`.
- **Follow-up ideas**:
  - Upstream `HTMLImageAttributes.onLoad` and `HTMLTableCellAttributes.colspan` back into `underreact/src/jsx-runtime.ts`.
  - Add Playwright E2E smoke tests against `wails3 dev` / `gitnap` HTTP server to exercise diff search, branch switching, and activity views in a real browser.
