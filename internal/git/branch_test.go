package git

import (
	"os"
	"os/exec"
	"testing"
)

func initBranchTestRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	runTestGit(t, repo, "config", "user.name", "Tester")
	runTestGit(t, repo, "config", "user.email", "tester@example.com")
	writeTestFile(t, repo, "file.txt", "base\n")
	runTestGit(t, repo, "add", "file.txt")
	runTestGit(t, repo, "commit", "-m", "feat: base commit")
	runTestGit(t, repo, "checkout", "-b", "feature")
	writeTestFile(t, repo, "file.txt", "feature\n")
	runTestGit(t, repo, "commit", "-am", "feat: feature change")
	runTestGit(t, repo, "checkout", "main")
	return repo
}

func runTestGitWithDates(t *testing.T, dir, isoDate string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=Tester",
		"GIT_AUTHOR_EMAIL=tester@example.com",
		"GIT_COMMITTER_NAME=Tester",
		"GIT_COMMITTER_EMAIL=tester@example.com",
		"GIT_AUTHOR_DATE="+isoDate,
		"GIT_COMMITTER_DATE="+isoDate,
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
	}
}

func TestListAndSwitchBranches(t *testing.T) {
	repo := initBranchTestRepo(t)

	list, err := ListBranches(repo)
	if err != nil {
		t.Fatalf("ListBranches failed: %v", err)
	}
	if len(list.Branches) != 2 || list.Current != "main" {
		t.Fatalf("unexpected branch list: %+v", list)
	}
	for _, b := range list.Branches {
		if b.LastActive == "" || b.LastActiveAt <= 0 {
			t.Fatalf("expected non-empty LastActive and positive LastActiveAt, got %+v", b)
		}
		if b.Name == "main" && !b.IsCurrent {
			t.Fatalf("main should be marked current: %+v", list)
		}
		if b.Name == "feature" && b.IsCurrent {
			t.Fatalf("feature should not be marked current: %+v", list)
		}
	}
	// No origin remote in the temp repo: no default branch.
	if list.DefaultBranch != "" {
		t.Fatalf("expected empty default branch, got %q", list.DefaultBranch)
	}

	// Point origin/HEAD at main and re-list.
	runTestGit(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	list, err = ListBranches(repo)
	if err != nil {
		t.Fatalf("ListBranches with origin/HEAD failed: %v", err)
	}
	if list.DefaultBranch != "main" {
		t.Fatalf("expected default branch main, got %+v", list)
	}

	info, err := SwitchBranch(repo, "feature")
	if err != nil {
		t.Fatalf("SwitchBranch failed: %v", err)
	}
	if info.Branch != "feature" {
		t.Fatalf("expected branch feature after switch, got %+v", info)
	}

	list, err = ListBranches(repo)
	if err != nil || list.Current != "feature" {
		t.Fatalf("expected current feature after switch, got %+v, err=%v", list, err)
	}
}

func TestListBranchesSortedByLastActive(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	writeTestFile(t, repo, "a.txt", "1\n")
	runTestGit(t, repo, "add", "a.txt")
	runTestGitWithDates(t, repo, "2024-01-01T10:00:00Z", "commit", "-m", "old main")

	runTestGit(t, repo, "checkout", "-b", "older-branch")
	writeTestFile(t, repo, "b.txt", "2\n")
	runTestGit(t, repo, "add", "b.txt")
	runTestGitWithDates(t, repo, "2024-02-01T10:00:00Z", "commit", "-m", "older branch")

	runTestGit(t, repo, "checkout", "main")
	runTestGit(t, repo, "checkout", "-b", "newest-branch")
	writeTestFile(t, repo, "c.txt", "3\n")
	runTestGit(t, repo, "add", "c.txt")
	runTestGitWithDates(t, repo, "2025-05-01T10:00:00Z", "commit", "-m", "newest branch")

	list, err := ListBranches(repo)
	if err != nil {
		t.Fatalf("ListBranches failed: %v", err)
	}
	if len(list.Branches) != 3 {
		t.Fatalf("expected 3 branches, got %+v", list.Branches)
	}
	if list.Branches[0].Name != "newest-branch" || list.Branches[1].Name != "older-branch" || list.Branches[2].Name != "main" {
		t.Fatalf("expected branches sorted newest-first, got %+v", list.Branches)
	}
}

func TestDeleteBranch(t *testing.T) {
	repo := initBranchTestRepo(t)

	// Cannot delete current branch.
	if err := DeleteBranch(repo, "main", false); err == nil {
		t.Fatal("expected error deleting current branch")
	}

	// Invalid names rejected.
	for _, bad := range []string{"", "--help", "-D", ".."} {
		if err := DeleteBranch(repo, bad, false); err == nil {
			t.Fatalf("expected error deleting invalid branch %q", bad)
		}
	}

	// Unmerged branch: -d fails, -D succeeds.
	if err := DeleteBranch(repo, "feature", false); err == nil {
		t.Fatal("expected safe delete (-d) to refuse unmerged branch")
	}
	if err := DeleteBranch(repo, "feature", true); err != nil {
		t.Fatalf("expected force delete (-D) to succeed, got: %v", err)
	}

	// Merged branch: -d succeeds.
	runTestGit(t, repo, "checkout", "-b", "merged-branch")
	runTestGit(t, repo, "checkout", "main")
	if err := DeleteBranch(repo, "merged-branch", false); err != nil {
		t.Fatalf("expected safe delete (-d) on merged branch to succeed, got: %v", err)
	}

	list, err := ListBranches(repo)
	if err != nil {
		t.Fatalf("ListBranches failed: %v", err)
	}
	if len(list.Branches) != 1 || list.Branches[0].Name != "main" {
		t.Fatalf("expected only main left, got %+v", list.Branches)
	}
}

func TestSwitchBranchRejectsInvalidName(t *testing.T) {
	repo := initBranchTestRepo(t)

	for _, bad := range []string{"", "--help", "-b", "..", "has space..x"} {
		if _, err := SwitchBranch(repo, bad); err == nil {
			t.Fatalf("expected error for branch name %q", bad)
		}
	}

	info, err := GetRepoInfo(repo)
	if err != nil || info.Branch != "main" {
		t.Fatalf("repo should stay on main after rejected switches, got %+v, err=%v", info, err)
	}
}

func TestSwitchBranchRefusesDirtyOverwrite(t *testing.T) {
	repo := initBranchTestRepo(t)

	// Uncommitted edit on main that switching to feature would overwrite.
	writeTestFile(t, repo, "file.txt", "dirty\n")
	if _, err := SwitchBranch(repo, "feature"); err == nil {
		t.Fatal("expected switch to fail on dirty worktree, got nil error")
	}

	info, err := GetRepoInfo(repo)
	if err != nil || info.Branch != "main" {
		t.Fatalf("repo should stay on main after failed switch, got %+v, err=%v", info, err)
	}
}
