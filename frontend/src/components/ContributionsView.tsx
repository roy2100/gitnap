import { batch, computed, signal, type Context, type ReadonlySignal } from "underreact";
import { GitService } from "../../bindings/gitnap";
import type {
  ActivityCommit,
  ActivityRepoBreakdown,
  ContributionDay,
  ContributionReport,
} from "../../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../../bindings/gitnap/internal/store/models";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  FolderGit2,
  GitCommitHorizontal,
  User,
  X,
} from "./Icons";

interface ContributionsViewProps {
  repos: ReadonlySignal<RepoEntry[]>;
  refreshToken: ReadonlySignal<number>;
  onOpenRepoHistory: (repoPath: string) => void;
  onOpenRepoCommit: (repoPath: string, hash: string) => void;
}

interface HeatmapCell {
  date: string;
  count: number;
  level: number;
  placeholder?: boolean;
}

interface MonthLabelPos {
  label: string;
  colIndex: number;
}

type ActivityWindow = "7d" | "30d" | "all";
type ActivityGroupBy = "repo" | "day";

const WEEKDAY_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const MONTH_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function parseDateParts(
  dateStr: string
): { year: number; month: number; day: number } | null {
  const parts = dateStr.split("-");
  if (parts.length !== 3) return null;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return null;
  }
  return { year, month, day };
}

function formatShortDate(dateStr: string): string {
  const p = parseDateParts(dateStr);
  if (!p) return dateStr;
  return `${MONTH_SHORT[p.month - 1]} ${p.day}`;
}

function formatLongDate(dateStr: string): { main: string; year: string } {
  const p = parseDateParts(dateStr);
  if (!p) return { main: dateStr, year: "" };
  return {
    main: `${MONTH_LONG[p.month - 1]} ${p.day},`,
    year: String(p.year),
  };
}

function formatTooltipDate(dateStr: string): string {
  const p = parseDateParts(dateStr);
  if (!p) return dateStr;
  return `${MONTH_SHORT[p.month - 1]} ${p.day}, ${p.year}`;
}

function formatDateRangeLabel(startDate: string, endDate: string): string {
  if (!startDate || !endDate) return "";
  if (startDate === endDate) return formatTooltipDate(startDate);
  const s = parseDateParts(startDate);
  const e = parseDateParts(endDate);
  if (!s || !e) return `${startDate} – ${endDate}`;
  if (s.year === e.year) {
    return `${MONTH_SHORT[s.month - 1]} ${s.day} – ${MONTH_SHORT[e.month - 1]} ${e.day}, ${e.year}`;
  }
  return `${MONTH_SHORT[s.month - 1]} ${s.day}, ${s.year} – ${MONTH_SHORT[e.month - 1]} ${e.day}, ${e.year}`;
}

function shiftDateKey(dateStr: string, deltaDays: number): string {
  const p = parseDateParts(dateStr);
  if (!p) return "";
  const dt = new Date(p.year, p.month - 1, p.day + deltaDays);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function formatRelativeDayDivider(
  dateStr: string,
  todayStr: string
): { main: string; sub: string } {
  const p = parseDateParts(dateStr);
  if (!p) return { main: dateStr, sub: "" };
  if (todayStr && dateStr === todayStr) {
    return { main: "Today", sub: formatTooltipDate(dateStr) };
  }
  if (todayStr && dateStr === shiftDateKey(todayStr, -1)) {
    return { main: "Yesterday", sub: formatTooltipDate(dateStr) };
  }
  const dow = new Date(p.year, p.month - 1, p.day).getDay();
  return {
    main: `${WEEKDAY_LONG[dow]}, ${MONTH_SHORT[p.month - 1]} ${p.day}`,
    sub: String(p.year),
  };
}

function formatMonthParts(label: string): { month: string; year: string } {
  const idx = label.lastIndexOf(" ");
  if (idx === -1) return { month: label, year: "" };
  return {
    month: label.slice(0, idx),
    year: label.slice(idx + 1),
  };
}

function buildHeatmapWeeks(days: ContributionDay[]): {
  weeks: HeatmapCell[][];
  monthLabels: MonthLabelPos[];
} {
  if (!days || days.length === 0) {
    return { weeks: [], monthLabels: [] };
  }

  const firstParts = parseDateParts(days[0].date);
  const leadingPad = firstParts
    ? new Date(firstParts.year, firstParts.month - 1, firstParts.day).getDay()
    : 0;

  const flat: HeatmapCell[] = [];
  for (let i = 0; i < leadingPad; i++) {
    flat.push({ date: `pad-${i}`, count: 0, level: 0, placeholder: true });
  }
  for (const d of days) {
    flat.push({ date: d.date, count: d.count, level: d.level });
  }
  while (flat.length % 7 !== 0) {
    flat.push({
      date: `pad-end-${flat.length}`,
      count: 0,
      level: 0,
      placeholder: true,
    });
  }

  const weeks: HeatmapCell[][] = [];
  for (let i = 0; i < flat.length; i += 7) {
    weeks.push(flat.slice(i, i + 7));
  }

  const monthLabels: MonthLabelPos[] = [];
  let prevMonthKey = "";
  for (let col = 0; col < weeks.length; col++) {
    const firstReal = weeks[col].find((c) => !c.placeholder);
    if (!firstReal) continue;
    const parts = parseDateParts(firstReal.date);
    if (!parts) continue;
    const mk = `${parts.year}-${parts.month}`;
    if (mk !== prevMonthKey) {
      const prev = monthLabels[monthLabels.length - 1];
      if (!prev || col - prev.colIndex >= 2) {
        monthLabels.push({
          label: MONTH_SHORT[parts.month - 1],
          colIndex: col,
        });
      }
      prevMonthKey = mk;
    }
  }

  return { weeks, monthLabels };
}

function monthDateRange(
  monthKey: string,
  clampStart?: string,
  clampEnd?: string
): { startDate: string; endDate: string } {
  const parts = monthKey.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return { startDate: clampStart || "", endDate: clampEnd || "" };
  }
  const lastDay = new Date(year, month, 0).getDate();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  let startDate = `${year}-${pad2(month)}-01`;
  let endDate = `${year}-${pad2(month)}-${pad2(lastDay)}`;
  if (clampStart && startDate < clampStart) startDate = clampStart;
  if (clampEnd && endDate > clampEnd) endDate = clampEnd;
  return { startDate, endDate };
}

function barToneClass(ratio: number): string {
  if (ratio >= 0.7) return "contrib-bar-l4";
  if (ratio >= 0.4) return "contrib-bar-l3";
  if (ratio >= 0.18) return "contrib-bar-l2";
  return "contrib-bar-l1";
}

export function ContributionsView(props: ContributionsViewProps, ctx: Context) {
  const selectedYear = signal<number>(0); // 0 = Last year
  const selectedRepoPath = signal<string>(""); // "" = All repos
  const selectedAuthor = signal<string>(""); // "" = All authors
  const includeMerges = signal<boolean>(false);
  const allBranches = signal<boolean>(true);
  const selectedDate = signal<string>("");
  const activityWindow = signal<ActivityWindow>("7d");
  const groupBy = signal<ActivityGroupBy>("day");

  const report = signal<ContributionReport | null>(null);
  const loading = signal<boolean>(true);
  const error = signal<string>("");

  const repoMenuOpen = signal(false);
  const authorMenuOpen = signal(false);
  const collapsedGroups = signal<Set<string>>(new Set());
  const visibleMonths = signal<number>(3);
  const visibleWindowDays = signal<number>(10);

  const expandCommits = signal<boolean>(true);
  const rowOverrides = signal<Set<string>>(new Set());
  const inlineCommits = signal<Record<string, ActivityCommit[]>>({});
  const inlineVisibleCounts = signal<Record<string, number>>({});
  const inlineLoading = signal<Record<string, boolean>>({});
  const inlineErrors = signal<Record<string, string>>({});

  let inlineEpoch = 0;
  const fetchedRowKeys = new Set<string>();
  let seqCounter = 0;

  const hoveredCell = signal<{
    date: string;
    count: number;
    leftPct: number;
    rowIndex: number;
  } | null>(null);

  let repoMenuEl: HTMLDivElement | null = null;
  let authorMenuEl: HTMLDivElement | null = null;

  // Close scope dropdowns on outside click / Escape
  ctx.watch(
    () => repoMenuOpen.get() || authorMenuOpen.get(),
    (anyOpen, onCleanup) => {
      if (!anyOpen) return;
      const onMouseDown = (e: MouseEvent) => {
        if (
          repoMenuOpen.peek() &&
          repoMenuEl &&
          !repoMenuEl.contains(e.target as Node)
        ) {
          repoMenuOpen.set(false);
        }
        if (
          authorMenuOpen.peek() &&
          authorMenuEl &&
          !authorMenuEl.contains(e.target as Node)
        ) {
          authorMenuOpen.set(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          repoMenuOpen.set(false);
          authorMenuOpen.set(false);
        }
      };
      document.addEventListener("mousedown", onMouseDown);
      document.addEventListener("keydown", onKeyDown);
      onCleanup(() => {
        document.removeEventListener("mousedown", onMouseDown);
        document.removeEventListener("keydown", onKeyDown);
      });
    },
    { immediate: false }
  );

  // If the selected single repo was removed from config, fall back to All Repositories
  ctx.watch(
    () => ({ repos: props.repos.get(), sel: selectedRepoPath.get() }),
    ({ repos, sel }) => {
      if (sel && !repos.some((r) => r.path === sel)) {
        selectedRepoPath.set("");
      }
    },
    { immediate: true }
  );

  const fetchReport = async () => {
    const seq = ++seqCounter;
    inlineEpoch++;
    fetchedRowKeys.clear();
    batch(() => {
      rowOverrides.set(new Set());
      inlineCommits.set({});
      inlineVisibleCounts.set({});
      inlineLoading.set({});
      inlineErrors.set({});
      loading.set(true);
      error.set("");
    });
    try {
      const selRepo = selectedRepoPath.peek();
      const repoPaths = selRepo ? [selRepo] : [];
      const data = await GitService.GetContributionActivity(
        repoPaths,
        selectedYear.peek(),
        selectedAuthor.peek(),
        includeMerges.peek(),
        allBranches.peek()
      );
      if (seq !== seqCounter) return;
      report.set(data);
    } catch (err) {
      if (seq !== seqCounter) return;
      error.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqCounter) {
        loading.set(false);
      }
    }
  };

  ctx.watch(
    () => [
      selectedRepoPath.get(),
      selectedYear.get(),
      selectedAuthor.get(),
      includeMerges.get(),
      allBranches.get(),
      props.refreshToken.get(),
      props.repos.get(),
    ],
    () => {
      void fetchReport();
    },
    { immediate: true }
  );

  // Reset selected date and pagination when year changes
  ctx.watch(
    selectedYear,
    () => {
      batch(() => {
        selectedDate.set("");
        visibleMonths.set(3);
        visibleWindowDays.set(10);
      });
    },
    { immediate: false }
  );

  // Reset day pagination when switching window or grouping
  ctx.watch(
    () => [activityWindow.get(), groupBy.get()] as const,
    () => {
      visibleWindowDays.set(10);
    },
    { immediate: false }
  );

  const heatmap = computed(() => buildHeatmapWeeks(report.get()?.days ?? []));
  const initialLoading = computed(() => loading.get() && !report.get());

  const availableYears = computed(() => {
    const yrs = report.get()?.availableYears;
    if (yrs && yrs.length > 0) {
      return yrs.slice(0, 3);
    }
    const y = new Date().getFullYear();
    return [y, y - 1, y - 2];
  });

  const selectedRepoEntry = computed(() => {
    const sel = selectedRepoPath.get();
    return props.repos.get().find((r) => r.path === sel);
  });

  const repoScopeLabel = computed(() => {
    const entry = selectedRepoEntry.get();
    return entry ? entry.name : `All Repositories · ${props.repos.get().length}`;
  });

  const authorScopeLabel = computed(() => {
    const sel = selectedAuthor.get();
    if (!sel) return "All Authors";
    const obj = (report.get()?.authors ?? []).find(
      (a) =>
        a.email.toLowerCase() === sel.toLowerCase() ||
        a.name.toLowerCase() === sel.toLowerCase()
    );
    return obj?.name || sel;
  });

  const toggleGroup = (key: string) => {
    collapsedGroups.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedDayBreakdowns = computed<ActivityRepoBreakdown[]>(() => {
    const date = selectedDate.get();
    const rep = report.get();
    if (!date || !rep?.dayDetails) return [];
    return rep.dayDetails[date] ?? [];
  });

  const selectedDayTotal = computed(() =>
    selectedDayBreakdowns.get().reduce((acc, item) => acc + item.commits, 0)
  );

  const effectiveWindow = computed<ActivityWindow>(() =>
    selectedYear.get() === 0 ? activityWindow.get() : "all"
  );

  const isRecentWindow = computed(
    () =>
      !selectedDate.get() &&
      (effectiveWindow.get() === "7d" || effectiveWindow.get() === "30d")
  );

  const windowData = computed(() => {
    const empty = {
      startDate: "",
      endDate: "",
      totalCommits: 0,
      repos: [] as ActivityRepoBreakdown[],
      days: [] as {
        date: string;
        totalCommits: number;
        repos: ActivityRepoBreakdown[];
      }[],
    };
    const yr = selectedYear.get();
    const effWin = effectiveWindow.get();
    if (yr !== 0 || (effWin !== "7d" && effWin !== "30d")) {
      return empty;
    }
    const rep = report.get();
    const allDays = rep?.days ?? [];
    if (allDays.length === 0) return empty;
    const count = effWin === "7d" ? 7 : 30;
    const slice = allDays.slice(-count);
    if (slice.length === 0) return empty;

    const startDate = slice[0].date;
    const endDate = slice[slice.length - 1].date;
    const dayDetails = rep?.dayDetails ?? {};
    const repoMap = new Map<string, ActivityRepoBreakdown>();
    const activeDayList: {
      date: string;
      totalCommits: number;
      repos: ActivityRepoBreakdown[];
    }[] = [];
    let totalCommits = 0;

    for (let i = slice.length - 1; i >= 0; i--) {
      const dateKey = slice[i].date;
      const dayRepos = dayDetails[dateKey] ?? [];
      if (dayRepos.length === 0) continue;
      let dayTotal = 0;
      for (const r of dayRepos) {
        dayTotal += r.commits;
        const existing = repoMap.get(r.repoPath);
        if (existing) {
          existing.commits += r.commits;
        } else {
          repoMap.set(r.repoPath, {
            repoPath: r.repoPath,
            repoName: r.repoName,
            commits: r.commits,
          });
        }
      }
      totalCommits += dayTotal;
      activeDayList.push({
        date: dateKey,
        totalCommits: dayTotal,
        repos: dayRepos,
      });
    }

    const reposList = Array.from(repoMap.values()).sort((a, b) => {
      if (a.commits !== b.commits) return b.commits - a.commits;
      return a.repoName.toLowerCase().localeCompare(b.repoName.toLowerCase());
    });

    return {
      startDate,
      endDate,
      totalCommits,
      repos: reposList,
      days: activeDayList,
    };
  });

  const displayedWindowDays = computed(() =>
    windowData.get().days.slice(0, visibleWindowDays.get())
  );
  const hasMoreWindowDays = computed(
    () => windowData.get().days.length > visibleWindowDays.get()
  );

  const months = computed(() => report.get()?.months ?? []);
  const displayedMonths = computed(() =>
    months.get().slice(0, visibleMonths.get())
  );
  const hasMoreMonths = computed(() => months.get().length > visibleMonths.get());

  const headingCount = computed(() =>
    (report.get()?.totalCommits ?? 0).toLocaleString()
  );
  const headingPeriod = computed(() =>
    selectedYear.get() === 0 ? "in the last year" : `in ${selectedYear.get()}`
  );
  const subtitleText = computed(() => {
    const entry = selectedRepoEntry.get();
    const len = props.repos.get().length;
    return entry
      ? `Local commits in ${entry.name}`
      : `Aggregated from ${len} local Git ${len === 1 ? "repository" : "repositories"}`;
  });

  const loadInlineCommits = async (
    rowKey: string,
    repoPath: string,
    startDate: string,
    endDate: string
  ) => {
    if (fetchedRowKeys.has(rowKey)) {
      return;
    }
    fetchedRowKeys.add(rowKey);

    const epoch = inlineEpoch;
    inlineLoading.update((prev) => ({ ...prev, [rowKey]: true }));
    inlineErrors.update((prev) => ({ ...prev, [rowKey]: "" }));
    try {
      const list = await GitService.GetContributionCommits(
        repoPath,
        startDate,
        endDate,
        selectedAuthor.peek(),
        includeMerges.peek(),
        allBranches.peek()
      );
      if (epoch !== inlineEpoch) return;
      inlineCommits.update((prev) => ({ ...prev, [rowKey]: list ?? [] }));
    } catch (err) {
      if (epoch !== inlineEpoch) return;
      fetchedRowKeys.delete(rowKey);
      inlineErrors.update((prev) => ({
        ...prev,
        [rowKey]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      if (epoch === inlineEpoch) {
        inlineLoading.update((prev) => ({ ...prev, [rowKey]: false }));
      }
    }
  };

  const isRowExpanded = (rowKey: string): boolean => {
    const overrides = rowOverrides.get();
    return expandCommits.get() ? !overrides.has(rowKey) : overrides.has(rowKey);
  };

  const handleToggleExpandCommits = () => {
    batch(() => {
      expandCommits.update((prev) => !prev);
      rowOverrides.set(new Set());
    });
  };

  const visibleRepoRows = computed(() => {
    const rep = report.get();
    if (!rep) return [];
    const collapsed = collapsedGroups.get();
    const rows: {
      periodKey: string;
      repoPath: string;
      startDate: string;
      endDate: string;
    }[] = [];

    const selDate = selectedDate.get();
    if (selDate) {
      const groupKey = `day:${selDate}`;
      if (!collapsed.has(groupKey)) {
        for (const item of selectedDayBreakdowns.get()) {
          rows.push({
            periodKey: groupKey,
            repoPath: item.repoPath,
            startDate: selDate,
            endDate: selDate,
          });
        }
      }
      return rows;
    }

    const recent = isRecentWindow.get();
    const grp = groupBy.get();
    const wd = windowData.get();

    if (recent && grp === "repo") {
      const groupKey = `window:${effectiveWindow.get()}:${wd.startDate}:${wd.endDate}`;
      if (!collapsed.has(groupKey)) {
        for (const item of wd.repos) {
          rows.push({
            periodKey: groupKey,
            repoPath: item.repoPath,
            startDate: wd.startDate,
            endDate: wd.endDate,
          });
        }
      }
      return rows;
    }

    if (recent && grp === "day") {
      for (const d of displayedWindowDays.get()) {
        const groupKey = `day:${d.date}`;
        if (collapsed.has(groupKey)) continue;
        for (const item of d.repos) {
          rows.push({
            periodKey: groupKey,
            repoPath: item.repoPath,
            startDate: d.date,
            endDate: d.date,
          });
        }
      }
      return rows;
    }

    for (const m of displayedMonths.get()) {
      const groupKey = `month:${m.monthKey}`;
      if (collapsed.has(groupKey)) continue;
      const range = monthDateRange(m.monthKey, rep.startDate, rep.endDate);
      for (const item of m.repos ?? []) {
        rows.push({
          periodKey: groupKey,
          repoPath: item.repoPath,
          startDate: range.startDate,
          endDate: range.endDate,
        });
      }
    }
    return rows;
  });

  // Fetch inline commits for all currently visible & expanded repository rows
  ctx.watch(
    () => ({
      rep: report.get(),
      isLoading: loading.get(),
      rows: visibleRepoRows.get(),
      exp: expandCommits.get(),
      overrides: rowOverrides.get(),
    }),
    ({ rep, isLoading, rows, exp, overrides }) => {
      if (!rep || isLoading) return;
      for (const row of rows) {
        const rowKey = `${row.periodKey}:${row.repoPath}`;
        const expanded = exp ? !overrides.has(rowKey) : overrides.has(rowKey);
        if (expanded) {
          void loadInlineCommits(
            rowKey,
            row.repoPath,
            row.startDate,
            row.endDate
          );
        }
      }
    },
    { immediate: true }
  );

  const handleToggleRepoRow = (
    periodKey: string,
    repoPath: string,
    startDate: string,
    endDate: string
  ) => {
    const rowKey = `${periodKey}:${repoPath}`;
    const curOverrides = rowOverrides.peek();
    const curExpanded = expandCommits.peek()
      ? !curOverrides.has(rowKey)
      : curOverrides.has(rowKey);
    const willExpand = !curExpanded;
    rowOverrides.update((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return next;
    });
    if (willExpand) {
      void loadInlineCommits(rowKey, repoPath, startDate, endDate);
    }
  };

  const renderRepoRows = (
    periodKey: string,
    startDate: string,
    endDate: string,
    items: ActivityRepoBreakdown[]
  ) => {
    const maxCommits = items.reduce((m, r) => Math.max(m, r.commits), 1);
    return (
      <div className="contrib-repo-rows">
        {items.map((item) => {
          const ratio = item.commits / maxCommits;
          const pct = Math.max(4, Math.round(ratio * 100));
          const rowKey = `${periodKey}:${item.repoPath}`;

          return (
            <div className="contrib-repo-block">
              <div className="contrib-repo-row">
                <div className="contrib-repo-meta">
                  <button
                    type="button"
                    className="contrib-repo-link"
                    onClick={() => props.onOpenRepoHistory(item.repoPath)}
                    title={`Open ${item.repoName} in History`}
                  >
                    {item.repoName}
                  </button>
                  <button
                    type="button"
                    className={() =>
                      `contrib-repo-commits-btn${isRowExpanded(rowKey) ? " expanded" : ""}`
                    }
                    onClick={() =>
                      handleToggleRepoRow(
                        periodKey,
                        item.repoPath,
                        startDate,
                        endDate
                      )
                    }
                    aria-expanded={() => isRowExpanded(rowKey)}
                    title={() =>
                      isRowExpanded(rowKey)
                        ? "Hide commits"
                        : "Preview commits inline"
                    }
                  >
                    <span>
                      {item.commits}{" "}
                      {item.commits === 1 ? "commit" : "commits"}
                    </span>
                    {() =>
                      isRowExpanded(rowKey) ? (
                        <ChevronDown size={12} />
                      ) : (
                        <ChevronRight size={12} />
                      )
                    }
                  </button>
                </div>
                <div className="contrib-bar-track" aria-hidden="true">
                  <div
                    className={`contrib-bar-fill ${barToneClass(ratio)}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>

              {() => {
                if (!isRowExpanded(rowKey)) return null;
                const isLoadingRow = Boolean(inlineLoading.get()[rowKey]);
                const rowError = inlineErrors.get()[rowKey];
                const commitsList = inlineCommits.get()[rowKey];

                if (isLoadingRow) {
                  return (
                    <div className="contrib-inline-commits">
                      <div className="contrib-inline-status">
                        Loading commits...
                      </div>
                    </div>
                  );
                }
                if (rowError) {
                  return (
                    <div className="contrib-inline-commits">
                      <div className="contrib-inline-status contrib-inline-error">
                        {rowError}
                      </div>
                    </div>
                  );
                }
                if (!commitsList || commitsList.length === 0) {
                  return (
                    <div className="contrib-inline-commits">
                      <div className="contrib-inline-status">
                        No matching commits found.
                      </div>
                    </div>
                  );
                }

                const visibleLimit = inlineVisibleCounts.get()[rowKey] ?? 15;
                const visibleCommits = commitsList.slice(0, visibleLimit);
                const remainingLoaded =
                  commitsList.length - visibleCommits.length;

                return (
                  <div className="contrib-inline-commits">
                    {visibleCommits.map((c) => (
                      <button
                        type="button"
                        className="contrib-inline-commit-row"
                        onClick={() =>
                          props.onOpenRepoCommit(item.repoPath, c.hash)
                        }
                        title={`${c.shortHash} — ${c.subject} (Click to inspect in History)`}
                      >
                        <span className="contrib-inline-sha">
                          {c.shortHash}
                        </span>
                        <span className="contrib-inline-subject">
                          {c.subject}
                        </span>
                        <span className="contrib-inline-date">
                          {c.dateLabel}
                        </span>
                      </button>
                    ))}
                    {remainingLoaded > 0 ? (
                      <div className="contrib-inline-more">
                        <button
                          type="button"
                          className="contrib-inline-more-link"
                          onClick={() =>
                            inlineVisibleCounts.update((prev) => ({
                              ...prev,
                              [rowKey]: (prev[rowKey] ?? 15) + 25,
                            }))
                          }
                        >
                          Show more commits ({remainingLoaded} more)
                        </button>
                      </div>
                    ) : (
                      item.commits > commitsList.length && (
                        <div className="contrib-inline-more">
                          Showing latest {commitsList.length} of {item.commits}{" "}
                          commits ·{" "}
                          <button
                            type="button"
                            className="contrib-inline-more-link"
                            onClick={() =>
                              props.onOpenRepoHistory(item.repoPath)
                            }
                          >
                            Open full history
                          </button>
                        </div>
                      )
                    )}
                  </div>
                );
              }}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <main className="contrib-page">
      <div className="contrib-container">
        {() =>
          error.get() ? (
            <div className="contrib-error" role="alert">
              {error}
            </div>
          ) : null
        }

        {/* Header & Controls */}
        <section className="contrib-header">
          <div className="contrib-header-left">
            <h1 className="contrib-title">
              {headingCount} contributions {headingPeriod}
            </h1>
            <p className="contrib-subtitle">
              {subtitleText}
              {() => {
                const rep = report.get();
                return rep && rep.skippedRepos > 0
                  ? ` · ${rep.skippedRepos} unavailable skipped`
                  : "";
              }}
            </p>
          </div>

          <div className="contrib-controls">
            <div
              className="contrib-year-segment"
              role="tablist"
              aria-label="Time range"
            >
              <button
                type="button"
                role="tab"
                aria-selected={() => selectedYear.get() === 0}
                className={() =>
                  `contrib-year-btn${selectedYear.get() === 0 ? " active" : ""}`
                }
                onClick={() => selectedYear.set(0)}
              >
                Last year
              </button>
              {() =>
                availableYears.get().map((y) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={() => selectedYear.get() === y}
                    className={() =>
                      `contrib-year-btn${selectedYear.get() === y ? " active" : ""}`
                    }
                    onClick={() => selectedYear.set(y)}
                  >
                    {y}
                  </button>
                ))
              }
            </div>

            {/* Repo Scope Filter */}
            <div
              className="contrib-dropdown-wrap"
              ref={(el) => {
                repoMenuEl = el;
              }}
            >
              <button
                type="button"
                className="contrib-filter-pill"
                onClick={() => {
                  authorMenuOpen.set(false);
                  repoMenuOpen.update((v) => !v);
                }}
              >
                <FolderGit2 size={13} className="contrib-filter-icon" />
                <span className="contrib-filter-label">{repoScopeLabel}</span>
                <ChevronDown size={13} className="contrib-filter-chevron" />
              </button>

              {() => {
                if (!repoMenuOpen.get()) return null;
                const allRepos = props.repos.get();
                const selRepo = selectedRepoPath.get();
                return (
                  <div
                    className="contrib-popover"
                    role="menu"
                    aria-label="Filter by repository"
                  >
                    <button
                      type="button"
                      className={`contrib-popover-item${selRepo === "" ? " active" : ""}`}
                      onClick={() => {
                        selectedRepoPath.set("");
                        repoMenuOpen.set(false);
                      }}
                    >
                      <Check
                        size={13}
                        style={{
                          visibility: selRepo === "" ? "visible" : "hidden",
                          color: "var(--accent)",
                          flexShrink: "0",
                        }}
                      />
                      <span className="contrib-popover-name">
                        All Repositories
                      </span>
                      <span className="contrib-popover-count">
                        {allRepos.length}
                      </span>
                    </button>
                    <div className="contrib-popover-divider" />
                    {allRepos.map((r) => {
                      const isSelected = r.path === selRepo;
                      return (
                        <button
                          type="button"
                          className={`contrib-popover-item${isSelected ? " active" : ""}`}
                          onClick={() => {
                            selectedRepoPath.set(r.path);
                            repoMenuOpen.set(false);
                          }}
                        >
                          <Check
                            size={13}
                            style={{
                              visibility: isSelected ? "visible" : "hidden",
                              color: "var(--accent)",
                              flexShrink: "0",
                            }}
                          />
                          <span className="contrib-popover-name" title={r.path}>
                            {r.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              }}
            </div>

            {/* Author Scope Filter */}
            <div
              className="contrib-dropdown-wrap"
              ref={(el) => {
                authorMenuEl = el;
              }}
            >
              <button
                type="button"
                className="contrib-filter-pill"
                onClick={() => {
                  repoMenuOpen.set(false);
                  authorMenuOpen.update((v) => !v);
                }}
              >
                <User
                  size={13}
                  className="contrib-filter-icon contrib-filter-icon-accent"
                />
                <span className="contrib-filter-label">{authorScopeLabel}</span>
                <ChevronDown size={13} className="contrib-filter-chevron" />
              </button>

              {() => {
                if (!authorMenuOpen.get()) return null;
                const selAuthor = selectedAuthor.get();
                const authors = report.get()?.authors ?? [];
                return (
                  <div
                    className="contrib-popover"
                    role="menu"
                    aria-label="Filter by author"
                  >
                    <button
                      type="button"
                      className={`contrib-popover-item${selAuthor === "" ? " active" : ""}`}
                      onClick={() => {
                        selectedAuthor.set("");
                        authorMenuOpen.set(false);
                      }}
                    >
                      <Check
                        size={13}
                        style={{
                          visibility: selAuthor === "" ? "visible" : "hidden",
                          color: "var(--accent)",
                          flexShrink: "0",
                        }}
                      />
                      <span className="contrib-popover-name">All Authors</span>
                    </button>
                    {authors.length > 0 && (
                      <>
                        <div className="contrib-popover-divider" />
                        {authors.map((a) => {
                          const key = a.email || a.name;
                          const isSelected =
                            selAuthor.toLowerCase() === key.toLowerCase();
                          return (
                            <button
                              type="button"
                              className={`contrib-popover-item${isSelected ? " active" : ""}`}
                              onClick={() => {
                                selectedAuthor.set(key);
                                authorMenuOpen.set(false);
                              }}
                            >
                              <Check
                                size={13}
                                style={{
                                  visibility: isSelected ? "visible" : "hidden",
                                  color: "var(--accent)",
                                  flexShrink: "0",
                                }}
                              />
                              <div className="contrib-popover-author-info">
                                <span className="contrib-popover-name">
                                  {a.name || a.email}
                                </span>
                                {a.email && a.name && (
                                  <span className="contrib-popover-email">
                                    {a.email}
                                  </span>
                                )}
                              </div>
                              <span className="contrib-popover-count">
                                {a.commits}
                              </span>
                            </button>
                          );
                        })}
                      </>
                    )}
                  </div>
                );
              }}
            </div>
          </div>
        </section>

        {/* Compact KPI Strip */}
        <section className="contrib-kpi-grid" aria-label="Contribution summary">
          <div className="contrib-kpi-card">
            <span className="contrib-kpi-label">Total Commits</span>
            <span className="contrib-kpi-value">{headingCount}</span>
            <span className="contrib-kpi-sub contrib-kpi-sub-green">
              {() => {
                const days = report.get()?.activeDays ?? 0;
                return `${days} active ${days === 1 ? "day" : "days"}`;
              }}
            </span>
          </div>

          <div className="contrib-kpi-card">
            <span className="contrib-kpi-label">Active Streak</span>
            <span className="contrib-kpi-value">
              {() => {
                const s = report.get()?.currentStreak ?? 0;
                return `${s} ${s === 1 ? "day" : "days"}`;
              }}
            </span>
            <span className="contrib-kpi-sub">
              {() => {
                const l = report.get()?.longestStreak ?? 0;
                return `Longest: ${l} ${l === 1 ? "day" : "days"}`;
              }}
            </span>
          </div>

          <div className="contrib-kpi-card">
            <span className="contrib-kpi-label">Active Repos</span>
            <span className="contrib-kpi-value">
              {() => report.get()?.activeRepos ?? 0}
            </span>
            <span
              className="contrib-kpi-sub"
              title={() => report.get()?.topRepoName || ""}
            >
              {() => {
                const top = report.get()?.topRepoName;
                return top ? `Top: ${top}` : "No commits yet";
              }}
            </span>
          </div>

          <button
            type="button"
            className={() => {
              const busiest = report.get()?.busiestDay;
              return `contrib-kpi-card contrib-kpi-card-clickable${
                busiest && selectedDate.get() === busiest ? " active" : ""
              }`;
            }}
            disabled={() => !report.get()?.busiestDay}
            onClick={() => {
              const busiest = report.peek()?.busiestDay;
              if (!busiest) return;
              selectedDate.update((prev) => (prev === busiest ? "" : busiest));
            }}
            title={() => {
              const busiest = report.get()?.busiestDay;
              return busiest
                ? `Filter activity to ${formatTooltipDate(busiest)}`
                : undefined;
            }}
          >
            <span className="contrib-kpi-label">Busiest Day</span>
            <span className="contrib-kpi-value">
              {() => {
                const busiest = report.get()?.busiestDay;
                return busiest ? formatShortDate(busiest) : "—";
              }}
            </span>
            <span className="contrib-kpi-sub">
              {() => {
                const rep = report.get();
                if (!rep?.busiestDay) return "No commits yet";
                return `${rep.busiestDayCount} ${rep.busiestDayCount === 1 ? "commit" : "commits"}`;
              }}
            </span>
          </button>
        </section>

        {/* Contribution Heatmap Card */}
        <section
          className="contrib-heatmap-card"
          aria-label="Contribution heatmap"
        >
          {() => {
            if (loading.get() && !report.get()) {
              return (
                <div className="contrib-loading">
                  Scanning local repositories...
                </div>
              );
            }
            const { weeks, monthLabels } = heatmap.get();
            return (
              <>
                <div className="contrib-heatmap-body">
                  {/* Month labels row */}
                  <div className="contrib-heatmap-months-row">
                    <div className="contrib-weekday-spacer" />
                    <div
                      className="contrib-month-labels"
                      style={{
                        gridTemplateColumns: `repeat(${Math.max(1, weeks.length)}, minmax(0, 1fr))`,
                      }}
                    >
                      {monthLabels.map((m) => (
                        <span
                          className="contrib-month-label"
                          style={{ gridColumnStart: String(m.colIndex + 1) }}
                        >
                          {m.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Weekday labels + 53-week grid */}
                  <div className="contrib-heatmap-matrix-row">
                    <div className="contrib-weekday-labels" aria-hidden="true">
                      <span />
                      <span>Mon</span>
                      <span />
                      <span>Wed</span>
                      <span />
                      <span>Fri</span>
                      <span />
                    </div>

                    <div
                      className="contrib-heatmap-grid-wrap"
                      onMouseLeave={() => hoveredCell.set(null)}
                    >
                      {() => {
                        const cell = hoveredCell.get();
                        if (!cell) return null;
                        return (
                          <div
                            className="contrib-tooltip"
                            style={{
                              left: `${Math.max(10, Math.min(90, cell.leftPct))}%`,
                              top: `${cell.rowIndex * 14 - 8}px`,
                            }}
                          >
                            <strong>
                              {cell.count === 0
                                ? "No commits"
                                : `${cell.count} ${cell.count === 1 ? "commit" : "commits"}`}
                            </strong>{" "}
                            on {formatTooltipDate(cell.date)}
                          </div>
                        );
                      }}

                      <div
                        className="contrib-heatmap-grid"
                        style={{
                          gridTemplateColumns: `repeat(${Math.max(1, weeks.length)}, minmax(0, 1fr))`,
                        }}
                      >
                        {weeks.map((week, colIdx) =>
                          week.map((cell, rowIdx) => {
                            if (cell.placeholder) {
                              return (
                                <span
                                  className="contrib-cell contrib-cell-placeholder"
                                  style={{
                                    gridColumn: String(colIdx + 1),
                                    gridRow: String(rowIdx + 1),
                                  }}
                                  aria-hidden="true"
                                />
                              );
                            }
                            return (
                              <button
                                type="button"
                                className={() => {
                                  const isSelected =
                                    selectedDate.get() === cell.date;
                                  const recent = isRecentWindow.get();
                                  const wd = windowData.get();
                                  const isInWindow =
                                    recent &&
                                    Boolean(wd.startDate) &&
                                    cell.date >= wd.startDate &&
                                    cell.date <= wd.endDate;
                                  const isOutOfWindow =
                                    recent &&
                                    Boolean(wd.startDate) &&
                                    !isInWindow;
                                  return `contrib-cell contrib-level-${cell.level}${
                                    isSelected ? " selected" : ""
                                  }${isInWindow ? " in-window" : ""}${
                                    isOutOfWindow ? " out-of-window" : ""
                                  }`;
                                }}
                                style={{
                                  gridColumn: String(colIdx + 1),
                                  gridRow: String(rowIdx + 1),
                                }}
                                aria-label={`${cell.count} commits on ${cell.date}`}
                                aria-pressed={() =>
                                  selectedDate.get() === cell.date
                                }
                                onMouseEnter={() =>
                                  hoveredCell.set({
                                    date: cell.date,
                                    count: cell.count,
                                    leftPct:
                                      ((colIdx + 0.5) /
                                        Math.max(1, weeks.length)) *
                                      100,
                                    rowIndex: rowIdx,
                                  })
                                }
                                onClick={() =>
                                  selectedDate.update((prev) =>
                                    prev === cell.date ? "" : cell.date
                                  )
                                }
                              />
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="contrib-heatmap-footer">
                  <div className="contrib-counting-options">
                    <div
                      className="contrib-mini-segment"
                      role="group"
                      aria-label="Branch counting scope"
                    >
                      <button
                        type="button"
                        className={() =>
                          `contrib-mini-btn${allBranches.get() ? " active" : ""}`
                        }
                        onClick={() => allBranches.set(true)}
                      >
                        All branches
                      </button>
                      <button
                        type="button"
                        className={() =>
                          `contrib-mini-btn${!allBranches.get() ? " active" : ""}`
                        }
                        onClick={() => allBranches.set(false)}
                      >
                        Current branch
                      </button>
                    </div>

                    <label className="contrib-merge-toggle">
                      <input
                        type="checkbox"
                        checked={includeMerges}
                        onChange={(e) =>
                          includeMerges.set(
                            (e.currentTarget as HTMLInputElement).checked
                          )
                        }
                      />
                      <span>Include merges</span>
                    </label>
                  </div>

                  <div
                    className="contrib-legend"
                    aria-label="Contribution intensity legend"
                  >
                    <span>Less</span>
                    <span className="contrib-legend-swatch contrib-level-0" />
                    <span className="contrib-legend-swatch contrib-level-1" />
                    <span className="contrib-legend-swatch contrib-level-2" />
                    <span className="contrib-legend-swatch contrib-level-3" />
                    <span className="contrib-legend-swatch contrib-level-4" />
                    <span>More</span>
                  </div>
                </div>
              </>
            );
          }}
        </section>

        {/* Contribution Activity Timeline */}
        <section
          className="contrib-timeline-section"
          aria-label="Contribution activity"
        >
          <div className="contrib-timeline-header">
            <h2 className="contrib-section-title">Contribution activity</h2>

            <div className="contrib-timeline-filters">
              {() => {
                if (selectedYear.get() !== 0) return null;
                return (
                  <div
                    className="contrib-mini-segment"
                    role="tablist"
                    aria-label="Activity time window"
                  >
                    {(
                      [
                        { id: "7d", label: "7 days" },
                        { id: "30d", label: "30 days" },
                        { id: "all", label: "All" },
                      ] as const
                    ).map((opt) => (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={() =>
                          !selectedDate.get() &&
                          effectiveWindow.get() === opt.id
                        }
                        className={() =>
                          `contrib-mini-btn${
                            !selectedDate.get() &&
                            effectiveWindow.get() === opt.id
                              ? " active"
                              : ""
                          }`
                        }
                        onClick={() => {
                          selectedDate.set("");
                          activityWindow.set(opt.id);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                );
              }}

              {() => {
                if (!isRecentWindow.get()) return null;
                return (
                  <div
                    className="contrib-mini-segment"
                    role="group"
                    aria-label="Group activity by"
                  >
                    <button
                      type="button"
                      className={() =>
                        `contrib-mini-btn${groupBy.get() === "day" ? " active" : ""}`
                      }
                      onClick={() => groupBy.set("day")}
                    >
                      By day
                    </button>
                    <button
                      type="button"
                      className={() =>
                        `contrib-mini-btn${groupBy.get() === "repo" ? " active" : ""}`
                      }
                      onClick={() => groupBy.set("repo")}
                    >
                      By repo
                    </button>
                  </div>
                );
              }}

              <button
                type="button"
                className={() =>
                  `contrib-chip${expandCommits.get() ? " contrib-chip-selected" : ""}`
                }
                aria-pressed={expandCommits}
                onClick={handleToggleExpandCommits}
                title={() =>
                  expandCommits.get()
                    ? "Collapse all commit lists"
                    : "Expand all commit lists"
                }
              >
                <GitCommitHorizontal size={12} />
                <span>Show commits</span>
              </button>

              {() => {
                const selDate = selectedDate.get();
                if (!selDate) return null;
                const isSpecificYear = selectedYear.get() !== 0;
                return (
                  <>
                    {isSpecificYear && (
                      <button
                        type="button"
                        className="contrib-chip"
                        onClick={() => selectedDate.set("")}
                      >
                        All
                      </button>
                    )}
                    <button
                      type="button"
                      className="contrib-chip contrib-chip-selected"
                      onClick={() => selectedDate.set("")}
                      title="Clear selected day filter"
                    >
                      <span>Selected day: {formatShortDate(selDate)}</span>
                      <X size={12} />
                    </button>
                  </>
                );
              }}
            </div>
          </div>

          {() => {
            const selDate = selectedDate.get();
            if (selDate) {
              const { main, year } = formatLongDate(selDate);
              const groupKey = `day:${selDate}`;
              const breakdowns = selectedDayBreakdowns.get();
              const total = selectedDayTotal.get();
              return (
                <div className="contrib-timeline">
                  <div className="contrib-timeline-group">
                    <div className="contrib-date-divider">
                      <span className="contrib-date-label">
                        <strong>{main}</strong> {year}
                      </span>
                      <span className="contrib-date-line" />
                    </div>

                    {breakdowns.length === 0 ? (
                      <div className="contrib-empty-timeline">
                        No commits recorded on {formatTooltipDate(selDate)}.
                      </div>
                    ) : (
                      <div className="contrib-timeline-entry">
                        <div className="contrib-timeline-rail" />
                        <div className="contrib-timeline-node">
                          <GitCommitHorizontal size={14} />
                        </div>
                        <div className="contrib-timeline-content">
                          <div className="contrib-entry-header">
                            <span className="contrib-entry-title">
                              Created {total}{" "}
                              {total === 1 ? "commit" : "commits"} in{" "}
                              {breakdowns.length}{" "}
                              {breakdowns.length === 1
                                ? "repository"
                                : "repositories"}
                            </span>
                            <button
                              type="button"
                              className="contrib-collapse-btn"
                              onClick={() => toggleGroup(groupKey)}
                              aria-label={() =>
                                collapsedGroups.get().has(groupKey)
                                  ? "Expand details"
                                  : "Collapse details"
                              }
                            >
                              <ChevronsUpDown size={14} />
                            </button>
                          </div>
                          {() =>
                            collapsedGroups.get().has(groupKey)
                              ? null
                              : renderRepoRows(
                                  groupKey,
                                  selDate,
                                  selDate,
                                  breakdowns
                                )
                          }
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            if (isRecentWindow.get()) {
              if (initialLoading.get()) {
                return (
                  <div className="contrib-empty-timeline">
                    Loading contribution activity...
                  </div>
                );
              }
              const wd = windowData.get();
              const effWin = effectiveWindow.get();
              if (wd.totalCommits === 0) {
                return (
                  <div className="contrib-empty-timeline">
                    <span>
                      No commits recorded in the last{" "}
                      {effWin === "7d" ? "7 days" : "30 days"}.
                    </span>{" "}
                    {effWin === "7d" ? (
                      <button
                        type="button"
                        className="contrib-inline-more-link"
                        onClick={() => activityWindow.set("30d")}
                      >
                        View last 30 days
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="contrib-inline-more-link"
                        onClick={() => activityWindow.set("all")}
                      >
                        View all activity
                      </button>
                    )}
                  </div>
                );
              }

              if (groupBy.get() === "repo") {
                const groupKey = `window:${effWin}:${wd.startDate}:${wd.endDate}`;
                const rangeLabel = formatDateRangeLabel(
                  wd.startDate,
                  wd.endDate
                );
                return (
                  <div className="contrib-timeline">
                    <div className="contrib-timeline-group">
                      <div className="contrib-date-divider">
                        <span className="contrib-date-label">
                          <strong>
                            {effWin === "7d" ? "Last 7 days" : "Last 30 days"}
                          </strong>{" "}
                          {rangeLabel}
                        </span>
                        <span className="contrib-date-line" />
                      </div>

                      <div className="contrib-timeline-entry">
                        <div className="contrib-timeline-rail" />
                        <div className="contrib-timeline-node">
                          <GitCommitHorizontal size={14} />
                        </div>
                        <div className="contrib-timeline-content">
                          <div className="contrib-entry-header">
                            <span className="contrib-entry-title">
                              Created {wd.totalCommits}{" "}
                              {wd.totalCommits === 1 ? "commit" : "commits"} in{" "}
                              {wd.repos.length}{" "}
                              {wd.repos.length === 1
                                ? "repository"
                                : "repositories"}
                            </span>
                            <button
                              type="button"
                              className="contrib-collapse-btn"
                              onClick={() => toggleGroup(groupKey)}
                              aria-label={() =>
                                collapsedGroups.get().has(groupKey)
                                  ? "Expand details"
                                  : "Collapse details"
                              }
                            >
                              <ChevronsUpDown size={14} />
                            </button>
                          </div>
                          {() =>
                            collapsedGroups.get().has(groupKey)
                              ? null
                              : renderRepoRows(
                                  groupKey,
                                  wd.startDate,
                                  wd.endDate,
                                  wd.repos
                                )
                          }
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }

              const days = displayedWindowDays.get();
              const endDate = report.get()?.endDate ?? "";
              return (
                <div className="contrib-timeline">
                  {days.map((d) => {
                    const { main, sub } = formatRelativeDayDivider(
                      d.date,
                      endDate
                    );
                    const groupKey = `day:${d.date}`;
                    return (
                      <div className="contrib-timeline-group">
                        <div className="contrib-date-divider">
                          <span className="contrib-date-label">
                            <strong>{main}</strong> {sub}
                          </span>
                          <span className="contrib-date-line" />
                        </div>

                        <div className="contrib-timeline-entry">
                          <div className="contrib-timeline-rail" />
                          <div className="contrib-timeline-node">
                            <GitCommitHorizontal size={14} />
                          </div>
                          <div className="contrib-timeline-content">
                            <div className="contrib-entry-header">
                              <span className="contrib-entry-title">
                                Created {d.totalCommits}{" "}
                                {d.totalCommits === 1 ? "commit" : "commits"} in{" "}
                                {d.repos.length}{" "}
                                {d.repos.length === 1
                                  ? "repository"
                                  : "repositories"}
                              </span>
                              <button
                                type="button"
                                className="contrib-collapse-btn"
                                onClick={() => toggleGroup(groupKey)}
                                aria-label={() =>
                                  collapsedGroups.get().has(groupKey)
                                    ? "Expand details"
                                    : "Collapse details"
                                }
                              >
                                <ChevronsUpDown size={14} />
                              </button>
                            </div>
                            {() =>
                              collapsedGroups.get().has(groupKey)
                                ? null
                                : renderRepoRows(
                                    groupKey,
                                    d.date,
                                    d.date,
                                    d.repos
                                  )
                            }
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {() =>
                    hasMoreWindowDays.get() ? (
                      <button
                        type="button"
                        className="contrib-show-more"
                        onClick={() => visibleWindowDays.update((n) => n + 10)}
                      >
                        Show more days ({wd.days.length - days.length} more)
                      </button>
                    ) : null
                  }
                </div>
              );
            }

            const allMonths = months.get();
            if (allMonths.length === 0) {
              return (
                <div className="contrib-empty-timeline">
                  {() =>
                    loading.get()
                      ? "Loading contribution activity..."
                      : "No commits found for this time range and filter."
                  }
                </div>
              );
            }

            const rep = report.get();
            const shownMonths = displayedMonths.get();
            return (
              <div className="contrib-timeline">
                {shownMonths.map((m) => {
                  const { month, year } = formatMonthParts(m.label);
                  const groupKey = `month:${m.monthKey}`;
                  const range = monthDateRange(
                    m.monthKey,
                    rep?.startDate,
                    rep?.endDate
                  );
                  return (
                    <div className="contrib-timeline-group">
                      <div className="contrib-date-divider">
                        <span className="contrib-date-label">
                          <strong>{month}</strong> {year}
                        </span>
                        <span className="contrib-date-line" />
                      </div>

                      <div className="contrib-timeline-entry">
                        <div className="contrib-timeline-rail" />
                        <div className="contrib-timeline-node">
                          <GitCommitHorizontal size={14} />
                        </div>
                        <div className="contrib-timeline-content">
                          <div className="contrib-entry-header">
                            <span className="contrib-entry-title">
                              Created {m.totalCommits}{" "}
                              {m.totalCommits === 1 ? "commit" : "commits"} in{" "}
                              {m.repoCount}{" "}
                              {m.repoCount === 1
                                ? "repository"
                                : "repositories"}
                            </span>
                            <button
                              type="button"
                              className="contrib-collapse-btn"
                              onClick={() => toggleGroup(groupKey)}
                              aria-label={() =>
                                collapsedGroups.get().has(groupKey)
                                  ? "Expand details"
                                  : "Collapse details"
                              }
                            >
                              <ChevronsUpDown size={14} />
                            </button>
                          </div>
                          {() =>
                            collapsedGroups.get().has(groupKey)
                              ? null
                              : renderRepoRows(
                                  groupKey,
                                  range.startDate,
                                  range.endDate,
                                  m.repos ?? []
                                )
                          }
                        </div>
                      </div>
                    </div>
                  );
                })}

                {() =>
                  hasMoreMonths.get() ? (
                    <button
                      type="button"
                      className="contrib-show-more"
                      onClick={() => visibleMonths.update((n) => n + 3)}
                    >
                      Show more activity
                    </button>
                  ) : null
                }
              </div>
            );
          }}
        </section>
      </div>
    </main>
  );
}
