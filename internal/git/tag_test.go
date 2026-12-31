package git

import (
	"slices"
	"strings"
	"testing"
)

func initTagTestRepo(t *testing.T) (string, string, string) {
	t.Helper()
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	runTestGit(t, repo, "config", "user.name", "Tester")
	runTestGit(t, repo, "config", "user.email", "tester@example.com")

	writeTestFile(t, repo, "a.txt", "v1\n")
	runTestGit(t, repo, "add", "a.txt")
	runTestGit(t, repo, "commit", "-m", "feat: initial")
	firstHash := strings.TrimSpace(runTestGit(t, repo, "rev-parse", "HEAD"))

	writeTestFile(t, repo, "a.txt", "v2\n")
	runTestGit(t, repo, "add", "a.txt")
	runTestGit(t, repo, "commit", "-m", "feat: second")
	secondHash := strings.TrimSpace(runTestGit(t, repo, "rev-parse", "HEAD"))

	return repo, firstHash, secondHash
}

func TestTagsLifecycleAndCommitPopulation(t *testing.T) {
	repo, firstHash, secondHash := initTagTestRepo(t)

	// Create lightweight tag on first commit and annotated tag on second commit.
	if err := CreateTag(repo, "v0.1.0", firstHash, ""); err != nil {
		t.Fatalf("CreateTag lightweight failed: %v", err)
	}
	if err := CreateTag(repo, "v0.2.0", secondHash, "Release 0.2.0"); err != nil {
		t.Fatalf("CreateTag annotated failed: %v", err)
	}
	if err := CreateTag(repo, "latest", secondHash, ""); err != nil {
		t.Fatalf("CreateTag second tag on same commit failed: %v", err)
	}

	// Invalid tag names must be rejected.
	if err := CreateTag(repo, "-bad", secondHash, ""); err == nil {
		t.Fatalf("expected error for tag starting with dash")
	}
	if err := CreateTag(repo, "bad name", secondHash, ""); err == nil {
		t.Fatalf("expected error for tag with space")
	}

	// Verify GetCommits populates peeled tags for both lightweight and annotated tags.
	commits, err := GetCommits(repo, 0, 10, "")
	if err != nil {
		t.Fatalf("GetCommits failed: %v", err)
	}
	if len(commits) != 2 {
		t.Fatalf("expected 2 commits, got %d", len(commits))
	}
	if !slices.Contains(commits[0].Tags, "v0.2.0") || !slices.Contains(commits[0].Tags, "latest") {
		t.Fatalf("expected v0.2.0 and latest on HEAD commit, got %v", commits[0].Tags)
	}
	if !slices.Contains(commits[1].Tags, "v0.1.0") {
		t.Fatalf("expected v0.1.0 on first commit, got %v", commits[1].Tags)
	}

	// Verify GetCommitDetail populates tags as well.
	detail, err := GetCommitDetail(repo, secondHash)
	if err != nil {
		t.Fatalf("GetCommitDetail failed: %v", err)
	}
	if !slices.Contains(detail.Tags, "v0.2.0") || !slices.Contains(detail.Tags, "latest") {
		t.Fatalf("expected detail tags [latest v0.2.0], got %v", detail.Tags)
	}

	// Delete one tag and verify it disappears.
	if err := DeleteTag(repo, "latest"); err != nil {
		t.Fatalf("DeleteTag failed: %v", err)
	}
	detailAfter, err := GetCommitDetail(repo, secondHash)
	if err != nil {
		t.Fatalf("GetCommitDetail after delete failed: %v", err)
	}
	if slices.Contains(detailAfter.Tags, "latest") || !slices.Contains(detailAfter.Tags, "v0.2.0") {
		t.Fatalf("expected only v0.2.0 after deleting latest, got %v", detailAfter.Tags)
	}
}

func TestPushTag(t *testing.T) {
	repo, _, secondHash := initTagTestRepo(t)

	if err := CreateTag(repo, "v1.0.0", secondHash, "v1 release"); err != nil {
		t.Fatalf("CreateTag failed: %v", err)
	}

	// Pushing without a remote should fail clearly.
	if err := PushTag(repo, "v1.0.0"); err == nil {
		t.Fatalf("expected PushTag without remote to fail")
	}

	// Add a bare remote and push the tag.
	bare := t.TempDir()
	runTestGit(t, bare, "init", "--bare")
	runTestGit(t, repo, "remote", "add", "origin", bare)

	if err := PushTag(repo, "v1.0.0"); err != nil {
		t.Fatalf("PushTag to bare remote failed: %v", err)
	}

	remoteTags := strings.TrimSpace(runTestGit(t, bare, "tag", "-l"))
	if remoteTags != "v1.0.0" {
		t.Fatalf("expected remote tag v1.0.0, got %q", remoteTags)
	}
}

func TestCreateBranchFromCommitAndRevertCommit(t *testing.T) {
	repo, firstHash, secondHash := initTagTestRepo(t)

	// CreateBranch from firstHash.
	info, err := CreateBranch(repo, "release-v1", firstHash)
	if err != nil {
		t.Fatalf("CreateBranch failed: %v", err)
	}
	if info.Branch != "release-v1" {
		t.Fatalf("expected branch release-v1, got %q", info.Branch)
	}
	headHash := strings.TrimSpace(runTestGit(t, repo, "rev-parse", "HEAD"))
	if headHash != firstHash {
		t.Fatalf("expected HEAD at %s, got %s", firstHash, headHash)
	}

	// Switch back to main and revert secondHash.
	if _, err := SwitchBranch(repo, "main"); err != nil {
		t.Fatalf("SwitchBranch main failed: %v", err)
	}
	revInfo, err := RevertCommit(repo, secondHash)
	if err != nil {
		t.Fatalf("RevertCommit failed: %v", err)
	}
	if revInfo.Branch != "main" {
		t.Fatalf("expected branch main after revert, got %q", revInfo.Branch)
	}

	commits, err := GetCommits(repo, 0, 5, "")
	if err != nil {
		t.Fatalf("GetCommits after revert failed: %v", err)
	}
	if len(commits) != 3 || !strings.HasPrefix(commits[0].Subject, "Revert ") {
		t.Fatalf("expected 3 commits with Revert at HEAD, got %+v", commits)
	}
}
