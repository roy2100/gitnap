package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func initTestRepo(t *testing.T, dir string) {
	t.Helper()
	runCmd := func(env []string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		cmd.Env = append(os.Environ(), env...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}
	runCmd(nil, "init", "-b", "main")
	runCmd(nil, "config", "user.name", "Alice")
	runCmd(nil, "config", "user.email", "alice@example.com")
}

func makeDatedCommit(t *testing.T, dir, file, content, author, email string, at time.Time) {
	t.Helper()
	fullPath := filepath.Join(dir, file)
	if err := os.WriteFile(fullPath, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", fullPath, err)
	}
	iso := at.Format(time.RFC3339)
	env := append(os.Environ(),
		"GIT_AUTHOR_NAME="+author,
		"GIT_AUTHOR_EMAIL="+email,
		"GIT_AUTHOR_DATE="+iso,
		"GIT_COMMITTER_NAME="+author,
		"GIT_COMMITTER_EMAIL="+email,
		"GIT_COMMITTER_DATE="+iso,
	)
	for _, args := range [][]string{{"add", file}, {"commit", "-m", "commit " + content}} {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		cmd.Env = env
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
}

func TestGetContributionReportMultiRepoAndFiltering(t *testing.T) {
	tmp := t.TempDir()
	repoA := filepath.Join(tmp, "alpha")
	repoB := filepath.Join(tmp, "beta")
	unborn := filepath.Join(tmp, "empty-repo")
	missing := filepath.Join(tmp, "does-not-exist")

	initTestRepo(t, repoA)
	initTestRepo(t, repoB)
	initTestRepo(t, unborn)

	loc := time.FixedZone("UTC+8", 8*3600)
	now := time.Date(2026, time.September, 10, 10, 0, 0, 0, loc)

	// Repo A: 2 commits on Sep 9 (Alice), 1 on Sep 8 (Alice), 1 on Aug 15 (Bob)
	makeDatedCommit(t, repoA, "a.txt", "1", "Alice", "alice@example.com", time.Date(2026, 9, 9, 9, 0, 0, 0, loc))
	makeDatedCommit(t, repoA, "a.txt", "2", "Alice", "alice@example.com", time.Date(2026, 9, 9, 15, 0, 0, 0, loc))
	makeDatedCommit(t, repoA, "a.txt", "3", "Alice", "alice@example.com", time.Date(2026, 9, 8, 12, 0, 0, 0, loc))
	makeDatedCommit(t, repoA, "b.txt", "4", "Bob", "bob@example.com", time.Date(2026, 8, 15, 18, 0, 0, 0, loc))

	// Repo B: 1 commit on Sep 9 (Alice), 1 commit on Aug 15 (Alice)
	makeDatedCommit(t, repoB, "x.txt", "1", "Alice", "alice@example.com", time.Date(2026, 9, 9, 20, 0, 0, 0, loc))
	makeDatedCommit(t, repoB, "x.txt", "2", "Alice", "alice@example.com", time.Date(2026, 8, 15, 11, 0, 0, 0, loc))

	specs := []ActivityRepoSpec{
		{Path: repoA, Name: "alpha"},
		{Path: repoB, Name: "beta"},
		{Path: unborn, Name: "empty-repo"},
		{Path: missing, Name: "missing"},
	}

	// 1) Rolling last year, all authors
	report, err := getContributionReportAt(specs, 0, "", now)
	if err != nil {
		t.Fatalf("getContributionReportAt failed: %v", err)
	}
	if report.TotalCommits != 6 {
		t.Fatalf("expected 6 total commits, got %d", report.TotalCommits)
	}
	if report.ActiveRepos != 2 {
		t.Fatalf("expected 2 active repos, got %d", report.ActiveRepos)
	}
	if report.TopRepoName != "alpha" {
		t.Fatalf("expected top repo alpha, got %q", report.TopRepoName)
	}
	if report.SkippedRepos != 1 {
		t.Fatalf("expected 1 skipped repo (missing), got %d", report.SkippedRepos)
	}
	if report.BusiestDay != "2026-09-09" || report.BusiestDayCount != 3 {
		t.Fatalf("expected busiest day 2026-09-09 (3), got %s (%d)", report.BusiestDay, report.BusiestDayCount)
	}
	// Today is Sep 10 (0 commits), Sep 9 and Sep 8 have commits -> current streak = 2
	if report.CurrentStreak != 2 || report.LongestStreak != 2 {
		t.Fatalf("expected current=2 longest=2 streak, got current=%d longest=%d", report.CurrentStreak, report.LongestStreak)
	}
	if len(report.Authors) != 2 || report.Authors[0].Email != "alice@example.com" || report.Authors[0].Commits != 5 {
		t.Fatalf("unexpected authors: %+v", report.Authors)
	}
	if len(report.Months) != 2 || report.Months[0].MonthKey != "2026-09" || report.Months[1].MonthKey != "2026-08" {
		t.Fatalf("unexpected months: %+v", report.Months)
	}
	sep9 := report.DayDetails["2026-09-09"]
	if len(sep9) != 2 || sep9[0].RepoName != "alpha" || sep9[0].Commits != 2 || sep9[1].RepoName != "beta" || sep9[1].Commits != 1 {
		t.Fatalf("unexpected Sep 9 breakdown: %+v", sep9)
	}

	// StartDate in rolling mode must be a Sunday
	startParsed, err := time.Parse("2006-01-02", report.StartDate)
	if err != nil || startParsed.Weekday() != time.Sunday {
		t.Fatalf("expected rolling startDate to be Sunday, got %s (%v)", report.StartDate, startParsed.Weekday())
	}

	// 2) Filter by author = bob@example.com
	bobReport, err := getContributionReportAt(specs, 2026, "bob@example.com", now)
	if err != nil {
		t.Fatalf("bobReport failed: %v", err)
	}
	if bobReport.TotalCommits != 1 || bobReport.ActiveRepos != 1 || bobReport.TopRepoName != "alpha" {
		t.Fatalf("unexpected bob report totals: %+v", bobReport)
	}
	// Full author list should still be preserved for the dropdown
	if len(bobReport.Authors) != 2 {
		t.Fatalf("expected 2 authors in dropdown even when filtered, got %d", len(bobReport.Authors))
	}
	if bobReport.StartDate != "2026-01-01" || bobReport.EndDate != "2026-12-31" {
		t.Fatalf("unexpected 2026 bounds: %s..%s", bobReport.StartDate, bobReport.EndDate)
	}
}

func TestContributionLevelQuantileResistsOutlier(t *testing.T) {
	// Typical days: 1..12 commits, plus one 55-commit outlier spike.
	counts := []int{0, 1, 1, 2, 2, 3, 4, 5, 6, 8, 10, 12, 55}
	days := make([]ContributionDay, len(counts))
	for i, c := range counts {
		days[i] = ContributionDay{Count: c}
	}
	thresholds := computeContributionThresholds(days)

	if lvl := computeContributionLevel(0, thresholds); lvl != 0 {
		t.Fatalf("expected 0 commits -> level 0, got %d", lvl)
	}
	if lvl := computeContributionLevel(1, thresholds); lvl != 1 {
		t.Fatalf("expected 1 commit -> level 1, got %d", lvl)
	}
	if lvl := computeContributionLevel(6, thresholds); lvl < 2 || lvl > 3 {
		t.Fatalf("expected 6 commits -> level 2 or 3 (not flattened to 1 by 55 outlier), got %d", lvl)
	}
	if lvl := computeContributionLevel(12, thresholds); lvl < 3 {
		t.Fatalf("expected 12 commits -> level 3 or 4, got %d", lvl)
	}
	if lvl := computeContributionLevel(55, thresholds); lvl != 4 {
		t.Fatalf("expected 55 commits -> level 4, got %d", lvl)
	}
}
