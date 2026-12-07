# Plan: Contributions & Activity View

## Goal

Add a GitHub-style **Contributions & Activity** dashboard to `GitNap` matching the approved Stitch design (`GitNap — Contributions`, project `15515872641199541083`, screen `573be1f7a6f94016a2d8e999e2ad7d04`, design system `Nordic Air Git`).

## Key Design Decisions & Trade-offs

1. **Entry point in `TopBar` (not `Sidebar`)**:
   - Contributions aggregate across all tracked local repositories and need a full-width canvas for the 53-week heatmap.
   - Place a compact `Activity` toggle pill on the right side of `TopBar` between the Sync button group and the Refresh icon button (active state: Soft Sky `#E8F4FD` / `#0284C7`).
   - Toggling `Activity` swaps `<main>` between the existing repo workspace (`Sidebar + Diff/CommitDetail`) and full-width `ContributionsView` without losing workspace selection state.
   - Clicking any repository name in the Activity timeline switches `activeRepoPath` to that repository, opens its `History` tab, and exits Activity view.
2. **Backend aggregation via `git` CLI (`internal/git/activity.go`)**:
   - Reuse `runGit` (`GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`) with bounded parallel execution across tracked repositories.
   - Query `git log --all --no-merges --format=%aI%x1f%an%x1f%ae --since=... --until=...` and bucket commits in local timezone (`YYYY-MM-DD`).
   - Gracefully skip unborn repositories (0 commits) or missing/deleted directories (`SkippedRepos`) so one stale path never breaks the dashboard.
   - Return `DayDetails map[string][]ActivityRepoBreakdown` alongside `Months` in a single payload so clicking any heatmap cell filters the timeline instantaneously with zero extra IPC round-trips.
3. **Time ranges & streak semantics**:
   - `year == 0` = rolling last year ending today (aligned to Sunday of the starting week for a clean 53-week calendar grid).
   - `year > 0` = Jan 1 to Dec 31 of that calendar year.
   - `CurrentStreak` counts backward from `EndDate` (or `EndDate - 1 day` if `EndDate` is today with 0 commits yet).

## Steps

1. Add contribution/activity data structures to `internal/git/types.go` and implement `GetContributionReport` in `internal/git/activity.go` with unit tests in `internal/git/activity_test.go`.
2. Expose `GetContributionActivity(repoPaths []string, year int, author string)` on `GitService` in `gitservice.go` and regenerate Wails TypeScript bindings (`wails3 generate bindings -clean=true -ts -i`).
3. Add the `Activity` toggle button to `frontend/src/components/TopBar.tsx` and wire full-width view switching + repo jump-to-history + refresh handling in `frontend/src/App.tsx`.
4. Build `frontend/src/components/ContributionsView.tsx` (header + year/repo/author filters, 4 KPI cards, 53-week botanical-green heatmap with hover tooltip and day selection, chronological Activity timeline with proportional bars and pagination) and add styles to `frontend/src/styles/app.css`.
5. Run `pnpm exec tsc --noEmit && pnpm build` and `go test -count=1 ./...` to verify everything compiles and passes.

## Risks

- **Timezone edge commits**: `--since`/`--until` in `git log` can miss commits near midnight across timezones if bounds are tight; pad Git CLI query bounds by ±24h and filter strictly by local `YYYY-MM-DD` in Go.
- **Stale async UI updates**: Rapidly toggling year/repo/author filters must use a monotonic sequence ref in React so older IPC responses cannot overwrite newer state.

## Outcome

- **Shipped**:
  - Backend aggregation in `internal/git/activity.go` (`GetContributionReport`) with bounded concurrent `git log --all --no-merges` scanning, local-timezone bucketing, percentile-based heatmap intensity thresholds (P25/P55/P85 over active days to resist outlier spikes), streak/busiest-day calculation, unborn/missing repo handling, and unit tests in `internal/git/activity_test.go`.
  - Wails service method `GitService.GetContributionActivity` in `gitservice.go` + regenerated TypeScript bindings (`frontend/bindings/`).
  - `TopBar` `Activity` toggle button (`frontend/src/components/TopBar.tsx`) positioned between Sync and Refresh, wired in `frontend/src/App.tsx` with repo-click jump-to-History and `Cmd+R` refresh support.
  - Full-width `ContributionsView` (`frontend/src/components/ContributionsView.tsx`) and Nordic Air styles (`frontend/src/styles/app.css`) with year/repo/author filters, 4 KPI cards, 53-week botanical-green heatmap with tooltip & day selection, and chronological Activity timeline with proportional bars and pagination.
- **Deviations**: None.
- **High-leverage follow-ups (shipped)**:
  - Inline expandable commit list per repository row in the Activity timeline (`GetContributionCommits`), with direct click-through to that exact commit in `History` (even across repositories).
  - Heatmap footer counting scope controls: `All branches / Current branch` toggle and `Include merges` toggle.
