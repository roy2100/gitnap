package git

import (
	"testing"
)

func initBranchTestRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	writeTestFile(t, repo, "file.txt", "base\n")
	runTestGit(t, repo, "add", "file.txt")
	runTestGit(t, repo, "commit", "-m", "feat: base commit")
	runTestGit(t, repo, "checkout", "-b", "feature")
	writeTestFile(t, repo, "file.txt", "feature\n")
	runTestGit(t, repo, "commit", "-am", "feat: feature change")
	runTestGit(t, repo, "checkout", "main")
	return repo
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
