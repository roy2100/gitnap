package git

import (
	"os"
	"path/filepath"
	"testing"
)

func initCommitTestRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	runTestGit(t, repo, "config", "user.name", "Tester")
	runTestGit(t, repo, "config", "user.email", "tester@example.com")
	return repo
}

func TestCommitChangesUnbornAndPartialSelection(t *testing.T) {
	repo := initCommitTestRepo(t)

	// Unborn HEAD: stage fileA externally, leave fileB untracked, commit only fileB.
	writeTestFile(t, repo, "a.txt", "alpha\n")
	writeTestFile(t, repo, "b.txt", "beta\n")
	runTestGit(t, repo, "add", "a.txt")

	info, err := CommitChanges(repo, "feat: add b only", "Body details here", []string{"b.txt"})
	if err != nil {
		t.Fatalf("CommitChanges unborn partial failed: %v", err)
	}
	if !info.HasCommits || info.ChangedCount != 1 {
		t.Fatalf("expected HasCommits=true and 1 remaining change, got %+v", info)
	}

	changes, err := GetWorkingChanges(repo)
	if err != nil || len(changes) != 1 || changes[0].Path != "a.txt" {
		t.Fatalf("expected only a.txt remaining in working changes, got %+v, err=%v", changes, err)
	}

	commits, err := GetCommits(repo, 0, 10, "")
	if err != nil || len(commits) != 1 {
		t.Fatalf("expected 1 commit, got %+v, err=%v", commits, err)
	}
	detail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail failed: %v", err)
	}
	if detail.Subject != "feat: add b only" || detail.Body != "Body details here" {
		t.Fatalf("unexpected commit message: %+v", detail)
	}
	if len(detail.Files) != 1 || detail.Files[0].Path != "b.txt" {
		t.Fatalf("expected only b.txt in commit, got %+v", detail.Files)
	}

	// Commit remaining a.txt.
	info, err = CommitChanges(repo, "feat: add a", "", []string{"a.txt"})
	if err != nil {
		t.Fatalf("CommitChanges a.txt failed: %v", err)
	}
	if info.ChangedCount != 0 {
		t.Fatalf("expected 0 remaining changes, got %+v", info)
	}
}

func TestCommitChangesModifiedDeletedRenamedAndErrors(t *testing.T) {
	repo := initCommitTestRepo(t)
	writeTestFile(t, repo, "keep.txt", "v1\n")
	writeTestFile(t, repo, "del.txt", "bye\n")
	writeTestFile(t, repo, "old.txt", "move me\n")
	runTestGit(t, repo, "add", ".")
	runTestGit(t, repo, "commit", "-m", "chore: seed")

	// Modify keep.txt (staged), delete del.txt, rename old.txt -> new.txt, and add extra.txt (unselected).
	writeTestFile(t, repo, "keep.txt", "v2\n")
	runTestGit(t, repo, "add", "keep.txt")
	if err := os.Remove(filepath.Join(repo, "del.txt")); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "mv", "old.txt", "new.txt")
	writeTestFile(t, repo, "extra.txt", "leave behind\n")
	runTestGit(t, repo, "add", "extra.txt")

	// Validation errors.
	if _, err := CommitChanges(repo, "   ", "", []string{"keep.txt"}); err == nil {
		t.Fatal("expected error for empty summary")
	}
	if _, err := CommitChanges(repo, "feat: none", "", []string{}); err == nil {
		t.Fatal("expected error for empty selection")
	}

	// Commit keep.txt, del.txt, and new.txt while leaving extra.txt uncommitted (even though extra.txt was staged).
	info, err := CommitChanges(repo, "feat: update files", "", []string{"keep.txt", "del.txt", "new.txt"})
	if err != nil {
		t.Fatalf("CommitChanges failed: %v", err)
	}
	if info.ChangedCount != 1 {
		t.Fatalf("expected 1 remaining change (extra.txt), got %+v", info)
	}

	changes, err := GetWorkingChanges(repo)
	if err != nil || len(changes) != 1 || changes[0].Path != "extra.txt" {
		t.Fatalf("expected extra.txt remaining, got %+v, err=%v", changes, err)
	}
}
