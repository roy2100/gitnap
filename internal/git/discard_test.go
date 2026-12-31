package git

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDiscardChangesAndIgnoreFile(t *testing.T) {
	origTrash := removeUntrackedFile
	removeUntrackedFile = os.RemoveAll
	t.Cleanup(func() { removeUntrackedFile = origTrash })

	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	runTestGit(t, repo, "config", "user.name", "Tester")
	runTestGit(t, repo, "config", "user.email", "tester@example.com")

	writeTestFile(t, repo, "tracked.txt", "original\n")
	writeTestFile(t, repo, "to-delete.txt", "keep me\n")
	runTestGit(t, repo, "add", ".")
	runTestGit(t, repo, "commit", "-m", "feat: base")

	// Modify tracked, delete tracked, add staged new file, create untracked file.
	writeTestFile(t, repo, "tracked.txt", "dirty\n")
	if err := os.Remove(filepath.Join(repo, "to-delete.txt")); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, repo, "staged-new.txt", "new\n")
	runTestGit(t, repo, "add", "staged-new.txt")
	writeTestFile(t, repo, "untracked.log", "temp\n")
	writeTestFile(t, repo, "ignore-me.tmp", "cache\n")

	// Test IgnoreFile appends cleanly and avoids duplicates.
	if _, err := IgnoreFile(repo, "ignore-me.tmp"); err != nil {
		t.Fatalf("IgnoreFile failed: %v", err)
	}
	if _, err := IgnoreFile(repo, "ignore-me.tmp"); err != nil {
		t.Fatalf("IgnoreFile duplicate call failed: %v", err)
	}
	giBytes, err := os.ReadFile(filepath.Join(repo, ".gitignore"))
	if err != nil {
		t.Fatalf("read .gitignore failed: %v", err)
	}
	if strings.Count(string(giBytes), "ignore-me.tmp") != 1 {
		t.Fatalf("expected exactly one ignore entry, got %q", string(giBytes))
	}

	// Reject path traversal.
	if _, err := DiscardChanges(repo, []DiscardTarget{{Path: "../escape", Status: "?"}}); err == nil {
		t.Fatalf("expected path traversal error")
	}

	// Discard modified, deleted, staged-new, and untracked files.
	info, err := DiscardChanges(repo, []DiscardTarget{
		{Path: "tracked.txt", Status: "M"},
		{Path: "to-delete.txt", Status: "D"},
		{Path: "staged-new.txt", Status: "A"},
		{Path: "untracked.log", Status: "?"},
		{Path: ".gitignore", Status: "?"},
	})
	if err != nil {
		t.Fatalf("DiscardChanges failed: %v", err)
	}
	if info.ChangedCount != 1 {
		// Only ignore-me.tmp remains untracked after .gitignore was discarded.
		t.Fatalf("expected 1 remaining change (ignore-me.tmp), got %d", info.ChangedCount)
	}
	gotTracked, _ := os.ReadFile(filepath.Join(repo, "tracked.txt"))
	if string(gotTracked) != "original\n" {
		t.Fatalf("tracked.txt not restored: %q", string(gotTracked))
	}
	if _, err := os.Stat(filepath.Join(repo, "to-delete.txt")); err != nil {
		t.Fatalf("to-delete.txt not restored: %v", err)
	}
	if _, err := os.Stat(filepath.Join(repo, "untracked.log")); !os.IsNotExist(err) {
		t.Fatalf("untracked.log should have been removed")
	}
	if _, err := os.Stat(filepath.Join(repo, "staged-new.txt")); !os.IsNotExist(err) {
		t.Fatalf("staged-new.txt should have been removed")
	}
}

func TestUndoAndAmendCommit(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	runTestGit(t, repo, "config", "user.name", "Tester")
	runTestGit(t, repo, "config", "user.email", "tester@example.com")

	writeTestFile(t, repo, "a.txt", "one\n")
	runTestGit(t, repo, "add", "a.txt")
	runTestGit(t, repo, "commit", "-m", "feat: first", "-m", "first body")

	// Amend message-only (no changed files selected).
	if _, err := AmendCommit(repo, "feat: first amended", "amended body", nil); err != nil {
		t.Fatalf("AmendCommit message-only failed: %v", err)
	}
	commits, err := GetCommits(repo, 0, 5, "")
	if err != nil || len(commits) != 1 || commits[0].Subject != "feat: first amended" {
		t.Fatalf("unexpected commits after amend: %+v, err=%v", commits, err)
	}

	// Add a second commit, then undo it.
	writeTestFile(t, repo, "b.txt", "two\n")
	runTestGit(t, repo, "add", "b.txt")
	runTestGit(t, repo, "commit", "-m", "feat: second", "-m", "second details")

	res, err := UndoLastCommit(repo)
	if err != nil {
		t.Fatalf("UndoLastCommit failed: %v", err)
	}
	if res.Summary != "feat: second" || res.Description != "second details" {
		t.Fatalf("unexpected undo result metadata: %+v", res)
	}
	if res.Info.ChangedCount != 1 {
		t.Fatalf("expected 1 staged change after undo, got %d", res.Info.ChangedCount)
	}

	// Also verify undoing the root commit works cleanly.
	runTestGit(t, repo, "reset", "--hard", "HEAD")
	rootRes, err := UndoLastCommit(repo)
	if err != nil {
		t.Fatalf("UndoLastCommit on root commit failed: %v", err)
	}
	if rootRes.Info.HasCommits {
		t.Fatalf("expected unborn repo after undoing root commit, got %+v", rootRes.Info)
	}
	if rootRes.Summary != "feat: first amended" {
		t.Fatalf("unexpected root summary: %q", rootRes.Summary)
	}
}

func TestRemoteBranchesAndCheckout(t *testing.T) {
	bare := t.TempDir()
	runTestGit(t, bare, "init", "--bare")

	seed := t.TempDir()
	runTestGit(t, seed, "init", "-b", "main")
	runTestGit(t, seed, "config", "user.name", "Tester")
	runTestGit(t, seed, "config", "user.email", "tester@example.com")
	writeTestFile(t, seed, "f.txt", "hi\n")
	runTestGit(t, seed, "add", ".")
	runTestGit(t, seed, "commit", "-m", "feat: init")
	runTestGit(t, seed, "remote", "add", "origin", bare)
	runTestGit(t, seed, "push", "-u", "origin", "main")
	runTestGit(t, seed, "switch", "-c", "remote-feat")
	writeTestFile(t, seed, "f.txt", "remote\n")
	runTestGit(t, seed, "commit", "-am", "feat: remote work")
	runTestGit(t, seed, "push", "-u", "origin", "remote-feat")
	runTestGit(t, seed, "switch", "main")
	runTestGit(t, seed, "branch", "-D", "remote-feat")

	list, err := ListBranches(seed)
	if err != nil {
		t.Fatalf("ListBranches failed: %v", err)
	}
	foundRemote := false
	for _, rb := range list.RemoteBranches {
		if rb.Name == "origin/remote-feat" {
			foundRemote = true
		}
	}
	if !foundRemote {
		t.Fatalf("expected origin/remote-feat in RemoteBranches, got %+v", list.RemoteBranches)
	}

	info, err := CheckoutRemoteBranch(seed, "origin/remote-feat")
	if err != nil {
		t.Fatalf("CheckoutRemoteBranch failed: %v", err)
	}
	if info.Branch != "remote-feat" || !info.Sync.HasUpstream || info.Sync.Upstream != "origin/remote-feat" {
		t.Fatalf("unexpected repo info after remote checkout: %+v", info)
	}
}
