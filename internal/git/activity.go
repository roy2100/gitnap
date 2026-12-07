package git

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxActivityScanConcurrency = 6
	maxInlineActivityCommits   = 200
)

type rawCommitEntry struct {
	dateKey string // YYYY-MM-DD in local time
	author  string
	email   string
}

type repoScanResult struct {
	repo    ActivityRepoSpec
	commits []rawCommitEntry
	skipped bool
}

// GetContributionReport aggregates commit activity across the given local
// repositories for the requested calendar year (or rolling last year when
// year <= 0), optional author filter (matching email or name, case-insensitive),
// and counting options (includeMerges, allBranches).
func GetContributionReport(repos []ActivityRepoSpec, year int, author string, includeMerges, allBranches bool) (ContributionReport, error) {
	return getContributionReportAt(repos, year, author, includeMerges, allBranches, time.Now())
}

func getContributionReportAt(repos []ActivityRepoSpec, year int, author string, includeMerges, allBranches bool, now time.Time) (ContributionReport, error) {
	loc := now.Location()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)

	var startDay, endDay time.Time
	if year > 0 {
		startDay = time.Date(year, time.January, 1, 0, 0, 0, 0, loc)
		endDay = time.Date(year, time.December, 31, 0, 0, 0, 0, loc)
	} else {
		year = 0
		endDay = today
		// Rolling 52 weeks aligned to Sunday so the heatmap forms a full 53-week grid.
		rawStart := today.AddDate(0, 0, -364)
		offsetToSunday := int(rawStart.Weekday())
		startDay = rawStart.AddDate(0, 0, -offsetToSunday)
	}

	availableYears := make([]int, 0, 4)
	for i := 0; i < 4; i++ {
		availableYears = append(availableYears, today.Year()-i)
	}
	if year > 0 {
		found := false
		for _, y := range availableYears {
			if y == year {
				found = true
				break
			}
		}
		if !found {
			availableYears = append(availableYears, year)
			sort.Sort(sort.Reverse(sort.IntSlice(availableYears)))
		}
	}

	startStr := startDay.Format("2006-01-02")
	endStr := endDay.Format("2006-01-02")

	// Pad git log bounds by 24h on each side so timezone offsets never clip boundary commits.
	sinceArg := startDay.AddDate(0, 0, -1).UTC().Format(time.RFC3339)
	untilArg := endDay.AddDate(0, 0, 2).UTC().Format(time.RFC3339)

	results := scanReposForActivity(repos, sinceArg, untilArg, startStr, endStr, includeMerges, allBranches, loc)

	authorFilter := strings.ToLower(strings.TrimSpace(author))

	// Collect author directory before applying author filter so the dropdown
	// always lists every author active in the selected repos & date range.
	type authorAgg struct {
		name    string
		email   string
		commits int
	}
	authorMap := make(map[string]*authorAgg)

	dayCounts := make(map[string]int)
	dayRepoCounts := make(map[string]map[string]int)
	monthRepoCounts := make(map[string]map[string]int)
	repoTotals := make(map[string]int)
	repoNames := make(map[string]string)

	skipped := 0
	for _, res := range results {
		if res.skipped {
			skipped++
			continue
		}
		repoName := res.repo.Name
		if repoName == "" {
			repoName = filepath.Base(res.repo.Path)
		}
		repoNames[res.repo.Path] = repoName

		for _, c := range res.commits {
			emailKey := strings.ToLower(strings.TrimSpace(c.email))
			nameKey := strings.ToLower(strings.TrimSpace(c.author))
			aggKey := emailKey
			if aggKey == "" {
				aggKey = nameKey
			}
			if aggKey != "" {
				entry, ok := authorMap[aggKey]
				if !ok {
					entry = &authorAgg{name: c.author, email: c.email}
					authorMap[aggKey] = entry
				} else if entry.name == "" && c.author != "" {
					entry.name = c.author
				}
				entry.commits++
			}

			if authorFilter != "" && emailKey != authorFilter && nameKey != authorFilter {
				continue
			}

			dayCounts[c.dateKey]++
			repoTotals[res.repo.Path]++

			if dayRepoCounts[c.dateKey] == nil {
				dayRepoCounts[c.dateKey] = make(map[string]int)
			}
			dayRepoCounts[c.dateKey][res.repo.Path]++

			monthKey := c.dateKey[:7]
			if monthRepoCounts[monthKey] == nil {
				monthRepoCounts[monthKey] = make(map[string]int)
			}
			monthRepoCounts[monthKey][res.repo.Path]++
		}
	}

	authors := make([]ActivityAuthor, 0, len(authorMap))
	for _, a := range authorMap {
		authors = append(authors, ActivityAuthor{
			Name:    a.name,
			Email:   a.email,
			Commits: a.commits,
		})
	}
	sort.Slice(authors, func(i, j int) bool {
		if authors[i].Commits != authors[j].Commits {
			return authors[i].Commits > authors[j].Commits
		}
		return strings.ToLower(authors[i].Name) < strings.ToLower(authors[j].Name)
	})

	// Build contiguous day series and compute max / streaks / busiest day.
	totalCommits := 0
	activeDays := 0
	maxDayCount := 0
	busiestDay := ""

	var rawDays []ContributionDay
	for d := startDay; !d.After(endDay); d = d.AddDate(0, 0, 1) {
		key := d.Format("2006-01-02")
		cnt := dayCounts[key]
		totalCommits += cnt
		if cnt > 0 {
			activeDays++
		}
		if cnt > maxDayCount {
			maxDayCount = cnt
			busiestDay = key
		}
		rawDays = append(rawDays, ContributionDay{
			Date:  key,
			Count: cnt,
		})
	}

	thresholds := computeContributionThresholds(rawDays)
	for i := range rawDays {
		rawDays[i].Level = computeContributionLevel(rawDays[i].Count, thresholds)
	}

	longestStreak := 0
	running := 0
	for _, d := range rawDays {
		if d.Count > 0 {
			running++
			if running > longestStreak {
				longestStreak = running
			}
		} else {
			running = 0
		}
	}

	// Current streak: anchored at min(endDay, today). If today has 0 commits yet,
	// allow the streak to continue from yesterday so morning views stay accurate.
	currentStreak := 0
	streakAnchor := endDay
	if streakAnchor.After(today) {
		streakAnchor = today
	}
	if !streakAnchor.Before(startDay) {
		anchorKey := streakAnchor.Format("2006-01-02")
		if dayCounts[anchorKey] == 0 && streakAnchor.Equal(today) {
			streakAnchor = streakAnchor.AddDate(0, 0, -1)
		}
		for d := streakAnchor; !d.Before(startDay); d = d.AddDate(0, 0, -1) {
			if dayCounts[d.Format("2006-01-02")] > 0 {
				currentStreak++
			} else {
				break
			}
		}
	}

	// Active repos & top repo.
	activeRepos := 0
	topRepoName := ""
	topRepoCount := 0
	for repoPath, cnt := range repoTotals {
		if cnt <= 0 {
			continue
		}
		activeRepos++
		name := repoNames[repoPath]
		if cnt > topRepoCount || (cnt == topRepoCount && name < topRepoName) {
			topRepoCount = cnt
			topRepoName = name
		}
	}

	// Build monthly timeline (newest month first).
	monthKeys := make([]string, 0, len(monthRepoCounts))
	for mk := range monthRepoCounts {
		monthKeys = append(monthKeys, mk)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(monthKeys)))

	months := make([]ActivityMonth, 0, len(monthKeys))
	for _, mk := range monthKeys {
		repoMap := monthRepoCounts[mk]
		breakdowns := buildRepoBreakdowns(repoMap, repoNames)
		monthTotal := 0
		for _, b := range breakdowns {
			monthTotal += b.Commits
		}
		if monthTotal == 0 {
			continue
		}
		label := mk
		if parsed, err := time.Parse("2006-01", mk); err == nil {
			label = parsed.Format("January 2006")
		}
		months = append(months, ActivityMonth{
			MonthKey:     mk,
			Label:        label,
			TotalCommits: monthTotal,
			RepoCount:    len(breakdowns),
			Repos:        breakdowns,
		})
	}

	// Build per-day breakdown map for instant client-side day filtering.
	dayDetails := make(map[string][]ActivityRepoBreakdown, len(dayRepoCounts))
	for dk, repoMap := range dayRepoCounts {
		breakdowns := buildRepoBreakdowns(repoMap, repoNames)
		if len(breakdowns) > 0 {
			dayDetails[dk] = breakdowns
		}
	}

	return ContributionReport{
		StartDate:       startStr,
		EndDate:         endStr,
		Year:            year,
		AvailableYears:  availableYears,
		Authors:         authors,
		TotalCommits:    totalCommits,
		ActiveDays:      activeDays,
		ActiveRepos:     activeRepos,
		TopRepoName:     topRepoName,
		CurrentStreak:   currentStreak,
		LongestStreak:   longestStreak,
		BusiestDay:      busiestDay,
		BusiestDayCount: maxDayCount,
		Days:            rawDays,
		Months:          months,
		DayDetails:      dayDetails,
		RepoCount:       len(repos),
		SkippedRepos:    skipped,
	}, nil
}

func scanReposForActivity(
	repos []ActivityRepoSpec,
	sinceArg, untilArg, startStr, endStr string,
	includeMerges, allBranches bool,
	loc *time.Location,
) []repoScanResult {
	results := make([]repoScanResult, len(repos))
	if len(repos) == 0 {
		return results
	}

	sem := make(chan struct{}, maxActivityScanConcurrency)
	var wg sync.WaitGroup
	for i, repo := range repos {
		wg.Add(1)
		go func(idx int, spec ActivityRepoSpec) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			results[idx] = scanSingleRepoActivity(spec, sinceArg, untilArg, startStr, endStr, includeMerges, allBranches, loc)
		}(i, repo)
	}
	wg.Wait()
	return results
}

func scanSingleRepoActivity(
	spec ActivityRepoSpec,
	sinceArg, untilArg, startStr, endStr string,
	includeMerges, allBranches bool,
	loc *time.Location,
) repoScanResult {
	if spec.Path == "" {
		return repoScanResult{repo: spec, skipped: true}
	}
	if _, err := os.Stat(spec.Path); err != nil {
		return repoScanResult{repo: spec, skipped: true}
	}

	ctx, cancel := context.WithTimeout(context.Background(), defaultGitTimeout)
	defer cancel()

	args := []string{"log"}
	if allBranches {
		args = append(args, "--all")
	}
	if !includeMerges {
		args = append(args, "--no-merges")
	}
	args = append(
		args,
		"--since="+sinceArg,
		"--until="+untilArg,
		"--format=%aI%x1f%an%x1f%ae",
	)

	out, err := runGit(ctx, spec.Path, args...)
	if err != nil {
		// Unborn repository (0 commits) is valid, not skipped.
		var gitErr *GitError
		if isUnbornLogError(err, &gitErr) {
			return repoScanResult{repo: spec}
		}
		return repoScanResult{repo: spec, skipped: true}
	}

	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	entries := make([]rawCommitEntry, 0, len(lines))
	for _, line := range lines {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\x1f", 3)
		if len(parts) < 3 {
			continue
		}
		parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(parts[0]))
		if err != nil {
			continue
		}
		dateKey := parsed.In(loc).Format("2006-01-02")
		if dateKey < startStr || dateKey > endStr {
			continue
		}
		entries = append(entries, rawCommitEntry{
			dateKey: dateKey,
			author:  strings.TrimSpace(parts[1]),
			email:   strings.TrimSpace(parts[2]),
		})
	}

	return repoScanResult{
		repo:    spec,
		commits: entries,
	}
}

func isUnbornLogError(err error, target **GitError) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "does not have any commits yet") ||
		strings.Contains(msg, "bad default revision")
}

type contributionThresholds struct {
	q1       int
	q2       int
	q3       int
	maxCount int
}

// computeContributionThresholds derives percentile cutoffs (P25 / P55 / P85)
// across active (non-zero) days so a single outlier spike does not flatten the
// visual contrast of normal productive days.
func computeContributionThresholds(days []ContributionDay) contributionThresholds {
	nonZero := make([]int, 0, len(days))
	maxCount := 0
	for _, d := range days {
		if d.Count > 0 {
			nonZero = append(nonZero, d.Count)
			if d.Count > maxCount {
				maxCount = d.Count
			}
		}
	}
	if len(nonZero) == 0 {
		return contributionThresholds{}
	}
	if maxCount <= 4 || len(nonZero) < 4 {
		return contributionThresholds{q1: 1, q2: 2, q3: 3, maxCount: maxCount}
	}

	sort.Ints(nonZero)
	n := len(nonZero)
	pct := func(p float64) int {
		idx := int(math.Floor(p * float64(n-1)))
		if idx < 0 {
			idx = 0
		}
		if idx >= n {
			idx = n - 1
		}
		return nonZero[idx]
	}

	q1 := pct(0.25)
	q2 := pct(0.55)
	q3 := pct(0.85)
	if q3 >= maxCount && maxCount > 1 {
		q3 = maxCount - 1
	}
	if q2 > q3 {
		q2 = q3
	}
	if q1 > q2 {
		q1 = q2
	}
	return contributionThresholds{q1: q1, q2: q2, q3: q3, maxCount: maxCount}
}

func computeContributionLevel(count int, t contributionThresholds) int {
	if count <= 0 || t.maxCount <= 0 {
		return 0
	}
	if count <= t.q1 {
		return 1
	}
	if count <= t.q2 {
		return 2
	}
	if count <= t.q3 {
		return 3
	}
	return 4
}

func buildRepoBreakdowns(repoMap map[string]int, repoNames map[string]string) []ActivityRepoBreakdown {
	list := make([]ActivityRepoBreakdown, 0, len(repoMap))
	for repoPath, count := range repoMap {
		if count <= 0 {
			continue
		}
		name := repoNames[repoPath]
		if name == "" {
			name = filepath.Base(repoPath)
		}
		list = append(list, ActivityRepoBreakdown{
			RepoPath: repoPath,
			RepoName: name,
			Commits:  count,
		})
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Commits != list[j].Commits {
			return list[i].Commits > list[j].Commits
		}
		return strings.ToLower(list[i].RepoName) < strings.ToLower(list[j].RepoName)
	})
	return list
}

// GetContributionCommits returns individual commits for a single repository within
// the inclusive local-date window [startDate, endDate] (YYYY-MM-DD), honoring the
// same author, merge, and branch scope flags as GetContributionReport.
func GetContributionCommits(
	repoPath, startDate, endDate, author string,
	includeMerges, allBranches bool,
) ([]ActivityCommit, error) {
	return getContributionCommitsInLoc(repoPath, startDate, endDate, author, includeMerges, allBranches, time.Local)
}

func getContributionCommitsInLoc(
	repoPath, startDate, endDate, author string,
	includeMerges, allBranches bool,
	loc *time.Location,
) ([]ActivityCommit, error) {
	if repoPath == "" {
		return []ActivityCommit{}, nil
	}
	startDay, err := time.ParseInLocation("2006-01-02", startDate, loc)
	if err != nil {
		return nil, err
	}
	endDay, err := time.ParseInLocation("2006-01-02", endDate, loc)
	if err != nil {
		return nil, err
	}

	sinceArg := startDay.AddDate(0, 0, -1).UTC().Format(time.RFC3339)
	untilArg := endDay.AddDate(0, 0, 2).UTC().Format(time.RFC3339)

	ctx, cancel := context.WithTimeout(context.Background(), defaultGitTimeout)
	defer cancel()

	args := []string{"log"}
	if allBranches {
		args = append(args, "--all")
	}
	if !includeMerges {
		args = append(args, "--no-merges")
	}
	args = append(
		args,
		"--since="+sinceArg,
		"--until="+untilArg,
		"--format=%H%x1f%h%x1f%aI%x1f%an%x1f%ae%x1f%s",
	)

	out, err := runGit(ctx, repoPath, args...)
	if err != nil {
		var gitErr *GitError
		if isUnbornLogError(err, &gitErr) {
			return []ActivityCommit{}, nil
		}
		return nil, err
	}

	authorFilter := strings.ToLower(strings.TrimSpace(author))
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	commits := make([]ActivityCommit, 0, len(lines))
	for _, line := range lines {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\x1f", 6)
		if len(parts) < 6 {
			continue
		}
		parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(parts[2]))
		if err != nil {
			continue
		}
		localTime := parsed.In(loc)
		dateKey := localTime.Format("2006-01-02")
		if dateKey < startDate || dateKey > endDate {
			continue
		}
		name := strings.TrimSpace(parts[3])
		email := strings.TrimSpace(parts[4])
		if authorFilter != "" &&
			strings.ToLower(email) != authorFilter &&
			strings.ToLower(name) != authorFilter {
			continue
		}

		commits = append(commits, ActivityCommit{
			Hash:      strings.TrimSpace(parts[0]),
			ShortHash: strings.TrimSpace(parts[1]),
			Subject:   strings.TrimSpace(parts[5]),
			Author:    name,
			DateISO:   strings.TrimSpace(parts[2]),
			DateLabel: localTime.Format("Jan 2, 15:04"),
		})
		if len(commits) >= maxInlineActivityCommits {
			break
		}
	}

	return commits, nil
}
