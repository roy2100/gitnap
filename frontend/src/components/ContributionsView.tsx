import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  FolderGit2,
  GitCommitHorizontal,
  User,
  X,
} from "lucide-react";
import { GitService } from "../../bindings/gitnap";
import type {
  ActivityCommit,
  ActivityRepoBreakdown,
  ContributionDay,
  ContributionReport,
} from "../../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../../bindings/gitnap/internal/store/models";

interface ContributionsViewProps {
  repos: RepoEntry[];
  refreshToken: number;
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

const AUTO_EXPAND_MAX_DAY_REPOS = 6;
const AUTO_EXPAND_MAX_WINDOW_REPOS = 8;
const AUTO_EXPAND_MAX_WINDOW_DAY_ROWS = 12;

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

function parseDateParts(dateStr: string): { year: number; month: number; day: number } | null {
  const parts = dateStr.split("-");
  if (parts.length !== 3) return null;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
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
      // Avoid crowding a label right next to the previous month label on narrow leading partial weeks.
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

export function ContributionsView({
  repos,
  refreshToken,
  onOpenRepoHistory,
  onOpenRepoCommit,
}: ContributionsViewProps) {
  const [selectedYear, setSelectedYear] = useState<number>(0); // 0 = Last year
  const [selectedRepoPath, setSelectedRepoPath] = useState<string>(""); // "" = All repos
  const [selectedAuthor, setSelectedAuthor] = useState<string>(""); // "" = All authors
  const [includeMerges, setIncludeMerges] = useState<boolean>(false);
  const [allBranches, setAllBranches] = useState<boolean>(true);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [activityWindow, setActivityWindow] = useState<ActivityWindow>("7d");
  const [groupBy, setGroupBy] = useState<ActivityGroupBy>("day");

  const [report, setReport] = useState<ContributionReport | null>(null);
  const [reportVersion, setReportVersion] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>("");

  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [authorMenuOpen, setAuthorMenuOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [visibleMonths, setVisibleMonths] = useState<number>(3);
  const [visibleWindowDays, setVisibleWindowDays] = useState<number>(10);

  // Inline expanded commit lists keyed by `${periodKey}:${repoPath}`
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const [inlineCommits, setInlineCommits] = useState<Record<string, ActivityCommit[]>>({});
  const [inlineVisibleCounts, setInlineVisibleCounts] = useState<Record<string, number>>({});
  const [inlineLoading, setInlineLoading] = useState<Record<string, boolean>>({});
  const [inlineErrors, setInlineErrors] = useState<Record<string, string>>({});
  const inlineEpochRef = useRef(0);
  const fetchedRowKeysRef = useRef<Set<string>>(new Set());
  const autoExpandedTokensRef = useRef<Set<string>>(new Set());

  const [hoveredCell, setHoveredCell] = useState<{
    date: string;
    count: number;
    leftPct: number;
    rowIndex: number;
  } | null>(null);

  const repoMenuRef = useRef<HTMLDivElement>(null);
  const authorMenuRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);

  // Close scope dropdowns on outside click / Escape
  useEffect(() => {
    if (!repoMenuOpen && !authorMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (repoMenuOpen && repoMenuRef.current && !repoMenuRef.current.contains(e.target as Node)) {
        setRepoMenuOpen(false);
      }
      if (
        authorMenuOpen &&
        authorMenuRef.current &&
        !authorMenuRef.current.contains(e.target as Node)
      ) {
        setAuthorMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setRepoMenuOpen(false);
        setAuthorMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [repoMenuOpen, authorMenuOpen]);

  // If the selected single repo was removed from config, fall back to All Repositories
  useEffect(() => {
    if (selectedRepoPath && !repos.some((r) => r.path === selectedRepoPath)) {
      setSelectedRepoPath("");
    }
  }, [repos, selectedRepoPath]);

  const fetchReport = useCallback(async () => {
    const seq = ++seqRef.current;
    inlineEpochRef.current++;
    fetchedRowKeysRef.current.clear();
    autoExpandedTokensRef.current.clear();
    setExpandedRows(new Set());
    setInlineCommits({});
    setInlineVisibleCounts({});
    setInlineLoading({});
    setInlineErrors({});
    setLoading(true);
    setError("");
    try {
      const repoPaths = selectedRepoPath ? [selectedRepoPath] : [];
      const data = await GitService.GetContributionActivity(
        repoPaths,
        selectedYear,
        selectedAuthor,
        includeMerges,
        allBranches
      );
      if (seq !== seqRef.current) return;
      setReport(data);
      setReportVersion((v) => v + 1);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [selectedRepoPath, selectedYear, selectedAuthor, includeMerges, allBranches]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport, refreshToken, repos]);

  // Reset selected date and pagination when year changes
  useEffect(() => {
    setSelectedDate("");
    setVisibleMonths(3);
    setVisibleWindowDays(10);
  }, [selectedYear]);

  // Reset day pagination when switching window or grouping
  useEffect(() => {
    setVisibleWindowDays(10);
  }, [activityWindow, groupBy]);

  const { weeks, monthLabels } = useMemo(
    () => buildHeatmapWeeks(report?.days ?? []),
    [report?.days]
  );

  const availableYears = useMemo(() => {
    if (report?.availableYears && report.availableYears.length > 0) {
      return report.availableYears.slice(0, 3);
    }
    const y = new Date().getFullYear();
    return [y, y - 1, y - 2];
  }, [report?.availableYears]);

  const selectedRepoEntry = repos.find((r) => r.path === selectedRepoPath);
  const repoScopeLabel = selectedRepoEntry
    ? selectedRepoEntry.name
    : `All Repositories · ${repos.length}`;

  const selectedAuthorObj = (report?.authors ?? []).find(
    (a) =>
      a.email.toLowerCase() === selectedAuthor.toLowerCase() ||
      a.name.toLowerCase() === selectedAuthor.toLowerCase()
  );
  const authorScopeLabel = selectedAuthor
    ? selectedAuthorObj?.name || selectedAuthor
    : "All Authors";

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedDayBreakdowns: ActivityRepoBreakdown[] = useMemo(() => {
    if (!selectedDate || !report?.dayDetails) return [];
    return report.dayDetails[selectedDate] ?? [];
  }, [selectedDate, report?.dayDetails]);

  const selectedDayTotal = useMemo(
    () => selectedDayBreakdowns.reduce((acc, item) => acc + item.commits, 0),
    [selectedDayBreakdowns]
  );

  const effectiveWindow: ActivityWindow = selectedYear === 0 ? activityWindow : "all";
  const isRecentWindow = !selectedDate && (effectiveWindow === "7d" || effectiveWindow === "30d");

  const windowData = useMemo(() => {
    const empty = {
      startDate: "",
      endDate: "",
      totalCommits: 0,
      repos: [] as ActivityRepoBreakdown[],
      days: [] as { date: string; totalCommits: number; repos: ActivityRepoBreakdown[] }[],
    };
    if (selectedYear !== 0 || (effectiveWindow !== "7d" && effectiveWindow !== "30d")) {
      return empty;
    }
    const allDays = report?.days ?? [];
    if (allDays.length === 0) return empty;
    const count = effectiveWindow === "7d" ? 7 : 30;
    const slice = allDays.slice(-count);
    if (slice.length === 0) return empty;

    const startDate = slice[0].date;
    const endDate = slice[slice.length - 1].date;
    const dayDetails = report?.dayDetails ?? {};
    const repoMap = new Map<string, ActivityRepoBreakdown>();
    const activeDayList: { date: string; totalCommits: number; repos: ActivityRepoBreakdown[] }[] =
      [];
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
  }, [selectedYear, effectiveWindow, report?.days, report?.dayDetails]);

  const displayedWindowDays = windowData.days.slice(0, visibleWindowDays);
  const hasMoreWindowDays = windowData.days.length > visibleWindowDays;

  const months = report?.months ?? [];
  const displayedMonths = months.slice(0, visibleMonths);
  const hasMoreMonths = months.length > visibleMonths;

  const headingCount = (report?.totalCommits ?? 0).toLocaleString();
  const headingPeriod =
    selectedYear === 0 ? "in the last year" : `in ${selectedYear}`;
  const subtitleText = selectedRepoEntry
    ? `Local commits in ${selectedRepoEntry.name}`
    : `Aggregated from ${repos.length} local Git ${repos.length === 1 ? "repository" : "repositories"}`;

  const loadInlineCommits = useCallback(
    async (rowKey: string, repoPath: string, startDate: string, endDate: string) => {
      if (fetchedRowKeysRef.current.has(rowKey)) {
        return;
      }
      fetchedRowKeysRef.current.add(rowKey);

      const epoch = inlineEpochRef.current;
      setInlineLoading((prev) => ({ ...prev, [rowKey]: true }));
      setInlineErrors((prev) => ({ ...prev, [rowKey]: "" }));
      try {
        const list = await GitService.GetContributionCommits(
          repoPath,
          startDate,
          endDate,
          selectedAuthor,
          includeMerges,
          allBranches
        );
        if (epoch !== inlineEpochRef.current) return;
        setInlineCommits((prev) => ({ ...prev, [rowKey]: list ?? [] }));
      } catch (err) {
        if (epoch !== inlineEpochRef.current) return;
        fetchedRowKeysRef.current.delete(rowKey);
        setInlineErrors((prev) => ({
          ...prev,
          [rowKey]: err instanceof Error ? err.message : String(err),
        }));
      } finally {
        if (epoch === inlineEpochRef.current) {
          setInlineLoading((prev) => ({ ...prev, [rowKey]: false }));
        }
      }
    },
    [selectedAuthor, includeMerges, allBranches]
  );

  const expandRowsBatch = useCallback(
    (rows: { periodKey: string; repoPath: string; startDate: string; endDate: string }[]) => {
      if (rows.length === 0) return;
      setExpandedRows((prev) => {
        const next = new Set(prev);
        for (const r of rows) {
          next.add(`${r.periodKey}:${r.repoPath}`);
        }
        return next;
      });
      for (const r of rows) {
        void loadInlineCommits(`${r.periodKey}:${r.repoPath}`, r.repoPath, r.startDate, r.endDate);
      }
    },
    [loadInlineCommits]
  );

  const collapseRowsBatch = useCallback((rowKeys: string[]) => {
    if (rowKeys.length === 0) return;
    setExpandedRows((prev) => {
      const next = new Set(prev);
      for (const k of rowKeys) {
        next.delete(k);
      }
      return next;
    });
  }, []);

  // Auto-expand short-window (7 days / 30 days) and single-day views once per report/view switch
  // so users immediately see commit subjects without clicking every repository row.
  useEffect(() => {
    if (!report || loading) return;
    const token = `${reportVersion}:${selectedDate ? `day:${selectedDate}` : `${effectiveWindow}:${groupBy}`}`;
    if (autoExpandedTokensRef.current.has(token)) return;
    autoExpandedTokensRef.current.add(token);

    if (selectedDate) {
      const groupKey = `day:${selectedDate}`;
      const rows = selectedDayBreakdowns.slice(0, AUTO_EXPAND_MAX_DAY_REPOS).map((item) => ({
        periodKey: groupKey,
        repoPath: item.repoPath,
        startDate: selectedDate,
        endDate: selectedDate,
      }));
      expandRowsBatch(rows);
      return;
    }

    if ((effectiveWindow === "7d" || effectiveWindow === "30d") && groupBy === "repo") {
      const groupKey = `window:${effectiveWindow}:${windowData.startDate}:${windowData.endDate}`;
      const sourceRepos =
        effectiveWindow === "30d"
          ? windowData.repos
          : windowData.repos.slice(0, AUTO_EXPAND_MAX_WINDOW_REPOS);
      const rows = sourceRepos.map((item) => ({
        periodKey: groupKey,
        repoPath: item.repoPath,
        startDate: windowData.startDate,
        endDate: windowData.endDate,
      }));
      expandRowsBatch(rows);
      return;
    }

    if ((effectiveWindow === "7d" || effectiveWindow === "30d") && groupBy === "day") {
      const maxRows = effectiveWindow === "30d" ? Infinity : AUTO_EXPAND_MAX_WINDOW_DAY_ROWS;
      const rows: { periodKey: string; repoPath: string; startDate: string; endDate: string }[] =
        [];
      for (const d of windowData.days) {
        const groupKey = `day:${d.date}`;
        for (const item of d.repos) {
          rows.push({
            periodKey: groupKey,
            repoPath: item.repoPath,
            startDate: d.date,
            endDate: d.date,
          });
          if (rows.length >= maxRows) break;
        }
        if (rows.length >= maxRows) break;
      }
      expandRowsBatch(rows);
    }
  }, [
    report,
    reportVersion,
    loading,
    selectedDate,
    selectedDayBreakdowns,
    effectiveWindow,
    groupBy,
    windowData,
    expandRowsBatch,
  ]);

  const handleToggleRepoRow = useCallback(
    async (periodKey: string, repoPath: string, startDate: string, endDate: string) => {
      const rowKey = `${periodKey}:${repoPath}`;
      const willExpand = !expandedRows.has(rowKey);
      setExpandedRows((prev) => {
        const next = new Set(prev);
        if (willExpand) {
          next.add(rowKey);
        } else {
          next.delete(rowKey);
        }
        return next;
      });

      if (!willExpand) return;
      await loadInlineCommits(rowKey, repoPath, startDate, endDate);
    },
    [expandedRows, loadInlineCommits]
  );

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
          const isExpanded = expandedRows.has(rowKey);
          const commitsList = inlineCommits[rowKey];
          const isLoadingRow = Boolean(inlineLoading[rowKey]);
          const rowError = inlineErrors[rowKey];

          return (
            <div key={item.repoPath} className="contrib-repo-block">
              <div className="contrib-repo-row">
                <div className="contrib-repo-meta">
                  <button
                    type="button"
                    className="contrib-repo-link"
                    onClick={() => onOpenRepoHistory(item.repoPath)}
                    title={`Open ${item.repoName} in History`}
                  >
                    {item.repoName}
                  </button>
                  <button
                    type="button"
                    className={`contrib-repo-commits-btn${isExpanded ? " expanded" : ""}`}
                    onClick={() =>
                      void handleToggleRepoRow(periodKey, item.repoPath, startDate, endDate)
                    }
                    aria-expanded={isExpanded}
                    title={isExpanded ? "Hide commits" : "Preview commits inline"}
                  >
                    <span>
                      {item.commits} {item.commits === 1 ? "commit" : "commits"}
                    </span>
                    {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                </div>
                <div className="contrib-bar-track" aria-hidden="true">
                  <div
                    className={`contrib-bar-fill ${barToneClass(ratio)}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>

              {isExpanded && (
                <div className="contrib-inline-commits">
                  {isLoadingRow ? (
                    <div className="contrib-inline-status">Loading commits...</div>
                  ) : rowError ? (
                    <div className="contrib-inline-status contrib-inline-error">{rowError}</div>
                  ) : !commitsList || commitsList.length === 0 ? (
                    <div className="contrib-inline-status">No matching commits found.</div>
                  ) : (
                    (() => {
                      const visibleLimit = inlineVisibleCounts[rowKey] ?? 15;
                      const visibleCommits = commitsList.slice(0, visibleLimit);
                      const remainingLoaded = commitsList.length - visibleCommits.length;
                      return (
                        <>
                          {visibleCommits.map((c) => (
                            <button
                              key={c.hash}
                              type="button"
                              className="contrib-inline-commit-row"
                              onClick={() => onOpenRepoCommit(item.repoPath, c.hash)}
                              title={`${c.shortHash} — ${c.subject} (Click to inspect in History)`}
                            >
                              <span className="contrib-inline-sha">{c.shortHash}</span>
                              <span className="contrib-inline-subject">{c.subject}</span>
                              <span className="contrib-inline-date">{c.dateLabel}</span>
                            </button>
                          ))}
                          {remainingLoaded > 0 ? (
                            <div className="contrib-inline-more">
                              <button
                                type="button"
                                className="contrib-inline-more-link"
                                onClick={() =>
                                  setInlineVisibleCounts((prev) => ({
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
                                Showing latest {commitsList.length} of {item.commits} commits ·{" "}
                                <button
                                  type="button"
                                  className="contrib-inline-more-link"
                                  onClick={() => onOpenRepoHistory(item.repoPath)}
                                >
                                  Open full history
                                </button>
                              </div>
                            )
                          )}
                        </>
                      );
                    })()
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <main className="contrib-page">
      <div className="contrib-container">
        {error && (
          <div className="contrib-error" role="alert">
            {error}
          </div>
        )}

        {/* Header & Controls */}
        <section className="contrib-header">
          <div className="contrib-header-left">
            <h1 className="contrib-title">
              {headingCount} contributions {headingPeriod}
            </h1>
            <p className="contrib-subtitle">
              {subtitleText}
              {report && report.skippedRepos > 0
                ? ` · ${report.skippedRepos} unavailable skipped`
                : ""}
            </p>
          </div>

          <div className="contrib-controls">
            <div className="contrib-year-segment" role="tablist" aria-label="Time range">
              <button
                type="button"
                role="tab"
                aria-selected={selectedYear === 0}
                className={`contrib-year-btn${selectedYear === 0 ? " active" : ""}`}
                onClick={() => setSelectedYear(0)}
              >
                Last year
              </button>
              {availableYears.map((y) => (
                <button
                  key={y}
                  type="button"
                  role="tab"
                  aria-selected={selectedYear === y}
                  className={`contrib-year-btn${selectedYear === y ? " active" : ""}`}
                  onClick={() => setSelectedYear(y)}
                >
                  {y}
                </button>
              ))}
            </div>

            {/* Repo Scope Filter */}
            <div className="contrib-dropdown-wrap" ref={repoMenuRef}>
              <button
                type="button"
                className="contrib-filter-pill"
                onClick={() => {
                  setAuthorMenuOpen(false);
                  setRepoMenuOpen((v) => !v);
                }}
              >
                <FolderGit2 size={13} className="contrib-filter-icon" />
                <span className="contrib-filter-label">{repoScopeLabel}</span>
                <ChevronDown size={13} className="contrib-filter-chevron" />
              </button>

              {repoMenuOpen && (
                <div className="contrib-popover" role="menu" aria-label="Filter by repository">
                  <button
                    type="button"
                    className={`contrib-popover-item${selectedRepoPath === "" ? " active" : ""}`}
                    onClick={() => {
                      setSelectedRepoPath("");
                      setRepoMenuOpen(false);
                    }}
                  >
                    <Check
                      size={13}
                      style={{
                        visibility: selectedRepoPath === "" ? "visible" : "hidden",
                        color: "var(--accent)",
                        flexShrink: 0,
                      }}
                    />
                    <span className="contrib-popover-name">All Repositories</span>
                    <span className="contrib-popover-count">{repos.length}</span>
                  </button>
                  <div className="contrib-popover-divider" />
                  {repos.map((r) => {
                    const isSelected = r.path === selectedRepoPath;
                    return (
                      <button
                        key={r.path}
                        type="button"
                        className={`contrib-popover-item${isSelected ? " active" : ""}`}
                        onClick={() => {
                          setSelectedRepoPath(r.path);
                          setRepoMenuOpen(false);
                        }}
                      >
                        <Check
                          size={13}
                          style={{
                            visibility: isSelected ? "visible" : "hidden",
                            color: "var(--accent)",
                            flexShrink: 0,
                          }}
                        />
                        <span className="contrib-popover-name" title={r.path}>
                          {r.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Author Scope Filter */}
            <div className="contrib-dropdown-wrap" ref={authorMenuRef}>
              <button
                type="button"
                className="contrib-filter-pill"
                onClick={() => {
                  setRepoMenuOpen(false);
                  setAuthorMenuOpen((v) => !v);
                }}
              >
                <User size={13} className="contrib-filter-icon contrib-filter-icon-accent" />
                <span className="contrib-filter-label">{authorScopeLabel}</span>
                <ChevronDown size={13} className="contrib-filter-chevron" />
              </button>

              {authorMenuOpen && (
                <div className="contrib-popover" role="menu" aria-label="Filter by author">
                  <button
                    type="button"
                    className={`contrib-popover-item${selectedAuthor === "" ? " active" : ""}`}
                    onClick={() => {
                      setSelectedAuthor("");
                      setAuthorMenuOpen(false);
                    }}
                  >
                    <Check
                      size={13}
                      style={{
                        visibility: selectedAuthor === "" ? "visible" : "hidden",
                        color: "var(--accent)",
                        flexShrink: 0,
                      }}
                    />
                    <span className="contrib-popover-name">All Authors</span>
                  </button>
                  {(report?.authors?.length ?? 0) > 0 && (
                    <>
                      <div className="contrib-popover-divider" />
                      {(report?.authors ?? []).map((a) => {
                        const key = a.email || a.name;
                        const isSelected =
                          selectedAuthor.toLowerCase() === key.toLowerCase();
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`contrib-popover-item${isSelected ? " active" : ""}`}
                            onClick={() => {
                              setSelectedAuthor(key);
                              setAuthorMenuOpen(false);
                            }}
                          >
                            <Check
                              size={13}
                              style={{
                                visibility: isSelected ? "visible" : "hidden",
                                color: "var(--accent)",
                                flexShrink: 0,
                              }}
                            />
                            <div className="contrib-popover-author-info">
                              <span className="contrib-popover-name">{a.name || a.email}</span>
                              {a.email && a.name && (
                                <span className="contrib-popover-email">{a.email}</span>
                              )}
                            </div>
                            <span className="contrib-popover-count">{a.commits}</span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Compact KPI Strip */}
        <section className="contrib-kpi-grid" aria-label="Contribution summary">
          <div className="contrib-kpi-card">
            <span className="contrib-kpi-label">Total Commits</span>
            <span className="contrib-kpi-value">{headingCount}</span>
            <span className="contrib-kpi-sub contrib-kpi-sub-green">
              {report?.activeDays ?? 0} active {(report?.activeDays ?? 0) === 1 ? "day" : "days"}
            </span>
          </div>

          <div className="contrib-kpi-card">
            <span className="contrib-kpi-label">Active Streak</span>
            <span className="contrib-kpi-value">
              {report?.currentStreak ?? 0} {(report?.currentStreak ?? 0) === 1 ? "day" : "days"}
            </span>
            <span className="contrib-kpi-sub">
              Longest: {report?.longestStreak ?? 0}{" "}
              {(report?.longestStreak ?? 0) === 1 ? "day" : "days"}
            </span>
          </div>

          <div className="contrib-kpi-card">
            <span className="contrib-kpi-label">Active Repos</span>
            <span className="contrib-kpi-value">{report?.activeRepos ?? 0}</span>
            <span className="contrib-kpi-sub" title={report?.topRepoName || ""}>
              {report?.topRepoName ? `Top: ${report.topRepoName}` : "No commits yet"}
            </span>
          </div>

          <button
            type="button"
            className={`contrib-kpi-card contrib-kpi-card-clickable${
              report?.busiestDay && selectedDate === report.busiestDay ? " active" : ""
            }`}
            disabled={!report?.busiestDay}
            onClick={() => {
              if (!report?.busiestDay) return;
              setSelectedDate((prev) =>
                prev === report.busiestDay ? "" : report.busiestDay
              );
            }}
            title={
              report?.busiestDay
                ? `Filter activity to ${formatTooltipDate(report.busiestDay)}`
                : undefined
            }
          >
            <span className="contrib-kpi-label">Busiest Day</span>
            <span className="contrib-kpi-value">
              {report?.busiestDay ? formatShortDate(report.busiestDay) : "—"}
            </span>
            <span className="contrib-kpi-sub">
              {report?.busiestDay
                ? `${report.busiestDayCount} ${report.busiestDayCount === 1 ? "commit" : "commits"}`
                : "No commits yet"}
            </span>
          </button>
        </section>

        {/* Contribution Heatmap Card */}
        <section className="contrib-heatmap-card" aria-label="Contribution heatmap">
          {loading && !report ? (
            <div className="contrib-loading">Scanning local repositories...</div>
          ) : (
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
                        key={`${m.label}-${m.colIndex}`}
                        className="contrib-month-label"
                        style={{ gridColumnStart: m.colIndex + 1 }}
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
                    onMouseLeave={() => setHoveredCell(null)}
                  >
                    {hoveredCell && (
                      <div
                        className="contrib-tooltip"
                        style={{
                          left: `${Math.max(10, Math.min(90, hoveredCell.leftPct))}%`,
                          top: `${hoveredCell.rowIndex * 14 - 8}px`,
                        }}
                      >
                        <strong>
                          {hoveredCell.count === 0
                            ? "No commits"
                            : `${hoveredCell.count} ${hoveredCell.count === 1 ? "commit" : "commits"}`}
                        </strong>{" "}
                        on {formatTooltipDate(hoveredCell.date)}
                      </div>
                    )}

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
                                key={cell.date}
                                className="contrib-cell contrib-cell-placeholder"
                                style={{
                                  gridColumn: colIdx + 1,
                                  gridRow: rowIdx + 1,
                                }}
                                aria-hidden="true"
                              />
                            );
                          }
                          const isSelected = selectedDate === cell.date;
                          const isInWindow =
                            isRecentWindow &&
                            Boolean(windowData.startDate) &&
                            cell.date >= windowData.startDate &&
                            cell.date <= windowData.endDate;
                          const isOutOfWindow =
                            isRecentWindow && Boolean(windowData.startDate) && !isInWindow;
                          return (
                            <button
                              key={cell.date}
                              type="button"
                              className={`contrib-cell contrib-level-${cell.level}${
                                isSelected ? " selected" : ""
                              }${isInWindow ? " in-window" : ""}${
                                isOutOfWindow ? " out-of-window" : ""
                              }`}
                              style={{
                                gridColumn: colIdx + 1,
                                gridRow: rowIdx + 1,
                              }}
                              aria-label={`${cell.count} commits on ${cell.date}`}
                              aria-pressed={isSelected}
                              onMouseEnter={() =>
                                setHoveredCell({
                                  date: cell.date,
                                  count: cell.count,
                                  leftPct: ((colIdx + 0.5) / Math.max(1, weeks.length)) * 100,
                                  rowIndex: rowIdx,
                                })
                              }
                              onClick={() =>
                                setSelectedDate((prev) => (prev === cell.date ? "" : cell.date))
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
                      className={`contrib-mini-btn${allBranches ? " active" : ""}`}
                      onClick={() => setAllBranches(true)}
                    >
                      All branches
                    </button>
                    <button
                      type="button"
                      className={`contrib-mini-btn${!allBranches ? " active" : ""}`}
                      onClick={() => setAllBranches(false)}
                    >
                      Current branch
                    </button>
                  </div>

                  <label className="contrib-merge-toggle">
                    <input
                      type="checkbox"
                      checked={includeMerges}
                      onChange={(e) => setIncludeMerges(e.target.checked)}
                    />
                    <span>Include merges</span>
                  </label>
                </div>

                <div className="contrib-legend" aria-label="Contribution intensity legend">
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
          )}
        </section>

        {/* Contribution Activity Timeline */}
        <section className="contrib-timeline-section" aria-label="Contribution activity">
          <div className="contrib-timeline-header">
            <h2 className="contrib-section-title">Contribution activity</h2>

            <div className="contrib-timeline-filters">
              {selectedYear === 0 && (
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
                  ).map((opt) => {
                    const isActive = !selectedDate && effectiveWindow === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className={`contrib-mini-btn${isActive ? " active" : ""}`}
                        onClick={() => {
                          setSelectedDate("");
                          setActivityWindow(opt.id);
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {isRecentWindow && (
                <div
                  className="contrib-mini-segment"
                  role="group"
                  aria-label="Group activity by"
                >
                  <button
                    type="button"
                    className={`contrib-mini-btn${groupBy === "day" ? " active" : ""}`}
                    onClick={() => setGroupBy("day")}
                  >
                    By day
                  </button>
                  <button
                    type="button"
                    className={`contrib-mini-btn${groupBy === "repo" ? " active" : ""}`}
                    onClick={() => setGroupBy("repo")}
                  >
                    By repo
                  </button>
                </div>
              )}

              {selectedDate && selectedYear !== 0 && (
                <button
                  type="button"
                  className="contrib-chip"
                  onClick={() => setSelectedDate("")}
                >
                  All
                </button>
              )}

              {selectedDate && (
                <button
                  type="button"
                  className="contrib-chip contrib-chip-selected"
                  onClick={() => setSelectedDate("")}
                  title="Clear selected day filter"
                >
                  <span>Selected day: {formatShortDate(selectedDate)}</span>
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {selectedDate ? (
            <div className="contrib-timeline">
              {(() => {
                const { main, year } = formatLongDate(selectedDate);
                const groupKey = `day:${selectedDate}`;
                const collapsed = collapsedGroups.has(groupKey);
                return (
                  <div className="contrib-timeline-group">
                    <div className="contrib-date-divider">
                      <span className="contrib-date-label">
                        <strong>{main}</strong> {year}
                      </span>
                      <span className="contrib-date-line" />
                    </div>

                    {selectedDayBreakdowns.length === 0 ? (
                      <div className="contrib-empty-timeline">
                        No commits recorded on {formatTooltipDate(selectedDate)}.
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
                              Created {selectedDayTotal}{" "}
                              {selectedDayTotal === 1 ? "commit" : "commits"} in{" "}
                              {selectedDayBreakdowns.length}{" "}
                              {selectedDayBreakdowns.length === 1
                                ? "repository"
                                : "repositories"}
                            </span>
                            <button
                              type="button"
                              className="contrib-collapse-btn"
                              onClick={() => toggleGroup(groupKey)}
                              aria-label={collapsed ? "Expand details" : "Collapse details"}
                            >
                              <ChevronsUpDown size={14} />
                            </button>
                          </div>
                          {!collapsed &&
                            renderRepoRows(
                              groupKey,
                              selectedDate,
                              selectedDate,
                              selectedDayBreakdowns
                            )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          ) : isRecentWindow ? (
            loading && !report ? (
              <div className="contrib-empty-timeline">Loading contribution activity...</div>
            ) : windowData.totalCommits === 0 ? (
              <div className="contrib-empty-timeline">
                <span>
                  No commits recorded in the last {effectiveWindow === "7d" ? "7 days" : "30 days"}.
                </span>{" "}
                {effectiveWindow === "7d" ? (
                  <button
                    type="button"
                    className="contrib-inline-more-link"
                    onClick={() => setActivityWindow("30d")}
                  >
                    View last 30 days
                  </button>
                ) : (
                  <button
                    type="button"
                    className="contrib-inline-more-link"
                    onClick={() => setActivityWindow("all")}
                  >
                    View all activity
                  </button>
                )}
              </div>
            ) : groupBy === "repo" ? (
              <div className="contrib-timeline">
                {(() => {
                  const groupKey = `window:${effectiveWindow}:${windowData.startDate}:${windowData.endDate}`;
                  const collapsed = collapsedGroups.has(groupKey);
                  const allRowKeys = windowData.repos.map((r) => `${groupKey}:${r.repoPath}`);
                  const allExpanded =
                    allRowKeys.length > 0 && allRowKeys.every((k) => expandedRows.has(k));
                  const rangeLabel = formatDateRangeLabel(
                    windowData.startDate,
                    windowData.endDate
                  );
                  return (
                    <div className="contrib-timeline-group">
                      <div className="contrib-date-divider">
                        <span className="contrib-date-label">
                          <strong>
                            {effectiveWindow === "7d" ? "Last 7 days" : "Last 30 days"}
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
                              Created {windowData.totalCommits}{" "}
                              {windowData.totalCommits === 1 ? "commit" : "commits"} in{" "}
                              {windowData.repos.length}{" "}
                              {windowData.repos.length === 1 ? "repository" : "repositories"}
                            </span>
                            <div className="contrib-entry-actions">
                              {!collapsed && windowData.repos.length > 0 && (
                                <button
                                  type="button"
                                  className="contrib-expand-all-btn"
                                  onClick={() => {
                                    if (allExpanded) {
                                      collapseRowsBatch(allRowKeys);
                                    } else {
                                      expandRowsBatch(
                                        windowData.repos.map((r) => ({
                                          periodKey: groupKey,
                                          repoPath: r.repoPath,
                                          startDate: windowData.startDate,
                                          endDate: windowData.endDate,
                                        }))
                                      );
                                    }
                                  }}
                                >
                                  {allExpanded ? "Collapse all" : "Expand all"}
                                </button>
                              )}
                              <button
                                type="button"
                                className="contrib-collapse-btn"
                                onClick={() => toggleGroup(groupKey)}
                                aria-label={collapsed ? "Expand details" : "Collapse details"}
                              >
                                <ChevronsUpDown size={14} />
                              </button>
                            </div>
                          </div>
                          {!collapsed &&
                            renderRepoRows(
                              groupKey,
                              windowData.startDate,
                              windowData.endDate,
                              windowData.repos
                            )}
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="contrib-timeline">
                {displayedWindowDays.map((d) => {
                  const { main, sub } = formatRelativeDayDivider(d.date, report?.endDate ?? "");
                  const groupKey = `day:${d.date}`;
                  const collapsed = collapsedGroups.has(groupKey);
                  return (
                    <div key={d.date} className="contrib-timeline-group">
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
                              {d.totalCommits === 1 ? "commit" : "commits"} in {d.repos.length}{" "}
                              {d.repos.length === 1 ? "repository" : "repositories"}
                            </span>
                            <button
                              type="button"
                              className="contrib-collapse-btn"
                              onClick={() => toggleGroup(groupKey)}
                              aria-label={collapsed ? "Expand details" : "Collapse details"}
                            >
                              <ChevronsUpDown size={14} />
                            </button>
                          </div>
                          {!collapsed && renderRepoRows(groupKey, d.date, d.date, d.repos)}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {hasMoreWindowDays && (
                  <button
                    type="button"
                    className="contrib-show-more"
                    onClick={() => setVisibleWindowDays((n) => n + 10)}
                  >
                    Show more days ({windowData.days.length - displayedWindowDays.length} more)
                  </button>
                )}
              </div>
            )
          ) : months.length === 0 ? (
            <div className="contrib-empty-timeline">
              {loading
                ? "Loading contribution activity..."
                : "No commits found for this time range and filter."}
            </div>
          ) : (
            <div className="contrib-timeline">
              {displayedMonths.map((m) => {
                const { month, year } = formatMonthParts(m.label);
                const groupKey = `month:${m.monthKey}`;
                const collapsed = collapsedGroups.has(groupKey);
                return (
                  <div key={m.monthKey} className="contrib-timeline-group">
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
                            {m.totalCommits === 1 ? "commit" : "commits"} in {m.repoCount}{" "}
                            {m.repoCount === 1 ? "repository" : "repositories"}
                          </span>
                          <button
                            type="button"
                            className="contrib-collapse-btn"
                            onClick={() => toggleGroup(groupKey)}
                            aria-label={collapsed ? "Expand details" : "Collapse details"}
                          >
                            <ChevronsUpDown size={14} />
                          </button>
                        </div>
                        {!collapsed && (() => {
                          const range = monthDateRange(
                            m.monthKey,
                            report?.startDate,
                            report?.endDate
                          );
                          return renderRepoRows(
                            groupKey,
                            range.startDate,
                            range.endDate,
                            m.repos ?? []
                          );
                        })()}
                      </div>
                    </div>
                  </div>
                );
              })}

              {hasMoreMonths && (
                <button
                  type="button"
                  className="contrib-show-more"
                  onClick={() => setVisibleMonths((n) => n + 3)}
                >
                  Show more activity
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
