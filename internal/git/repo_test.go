package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func runTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=Tester",
		"GIT_AUTHOR_EMAIL=tester@example.com",
		"GIT_COMMITTER_NAME=Tester",
		"GIT_COMMITTER_EMAIL=tester@example.com",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
	}
	return string(out)
}

func writeTestFile(t *testing.T, dir, rel, content string) {
	t.Helper()
	full := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestRepoUnbornAndWorkingAndHistory(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")

	// Unborn HEAD: repo info and commits should degrade cleanly.
	info, err := GetRepoInfo(repo)
	if err != nil {
		t.Fatalf("GetRepoInfo unborn failed: %v", err)
	}
	if info.HasCommits || info.Branch != "main" {
		t.Fatalf("unexpected unborn RepoInfo: %+v", info)
	}

	commits, err := GetCommits(repo, 0, 50, "")
	if err != nil {
		t.Fatalf("GetCommits unborn failed: %v", err)
	}
	if len(commits) != 0 {
		t.Fatalf("expected 0 commits on unborn repo, got %d", len(commits))
	}

	// Add staged and untracked files on unborn HEAD.
	writeTestFile(t, repo, "staged.txt", "line1\nline2\nline3\nline4\nline5\nworld\n")
	runTestGit(t, repo, "add", "staged.txt")
	writeTestFile(t, repo, "untracked 中文.txt", "line1\nline2\n")
	writeTestFile(t, repo, "image.bin", string([]byte{0x00, 0x01, 0x02, 0x03}))

	changes, err := GetWorkingChanges(repo)
	if err != nil {
		t.Fatalf("GetWorkingChanges unborn failed: %v", err)
	}
	if len(changes) != 3 {
		t.Fatalf("expected 3 changes, got %+v", changes)
	}

	stagedDiff, err := GetWorkingFileDiff(repo, "staged.txt", "", "A", false, false)
	if err != nil {
		t.Fatalf("GetWorkingFileDiff staged unborn failed: %v", err)
	}
	if stagedDiff.Additions != 6 {
		t.Fatalf("expected 6 additions for staged unborn file, got %+v", stagedDiff)
	}

	untrackedDiff, err := GetWorkingFileDiff(repo, "untracked 中文.txt", "", "?", false, false)
	if err != nil {
		t.Fatalf("GetWorkingFileDiff untracked CJK failed: %v", err)
	}
	if untrackedDiff.Additions != 2 {
		t.Fatalf("expected 2 additions for untracked CJK file, got %+v", untrackedDiff)
	}

	binDiff, err := GetWorkingFileDiff(repo, "image.bin", "", "?", false, false)
	if err != nil {
		t.Fatalf("GetWorkingFileDiff untracked binary failed: %v", err)
	}
	if !binDiff.IsBinary {
		t.Fatalf("expected IsBinary=true for untracked binary, got %+v", binDiff)
	}

	// Create root commit.
	runTestGit(t, repo, "add", ".")
	runTestGit(t, repo, "commit", "-m", "feat: initial commit\n\nBody paragraph here.")

	// Create feature branch, make a commit, merge back with --no-ff to test merge commit diff.
	runTestGit(t, repo, "checkout", "-b", "feature")
	writeTestFile(t, repo, "feature.txt", "feature line 1\n")
	runTestGit(t, repo, "add", "feature.txt")
	runTestGit(t, repo, "commit", "-m", "feat: add feature")

	runTestGit(t, repo, "checkout", "main")
	runTestGit(t, repo, "merge", "--no-ff", "feature", "-m", "merge: bring in feature")

	// Also create a rename + worktree edit and a bracket pathspec filename to test unified Changes diff.
	runTestGit(t, repo, "mv", "staged.txt", "renamed.txt")
	writeTestFile(t, repo, "renamed.txt", "line1\nline2\nline3\nline4\nline5\nworld modified\n")
	writeTestFile(t, repo, "app/[id]/page.tsx", "export default function Page() { return null; }\n")
	runTestGit(t, repo, "add", "app/[id]/page.tsx")

	info, err = GetRepoInfo(repo)
	if err != nil {
		t.Fatalf("GetRepoInfo after commits failed: %v", err)
	}
	if !info.HasCommits || info.Branch != "main" || info.ChangedCount != 2 {
		t.Fatalf("unexpected RepoInfo: %+v", info)
	}

	renameChanges, err := GetWorkingChanges(repo)
	if err != nil || len(renameChanges) != 2 {
		t.Fatalf("expected 2 changes, got %+v, err=%v", renameChanges, err)
	}
	var renameEntry, bracketEntry ChangedFile
	for _, ch := range renameChanges {
		if ch.Path == "renamed.txt" {
			renameEntry = ch
		}
		if ch.Path == "app/[id]/page.tsx" {
			bracketEntry = ch
		}
	}
	if renameEntry.Status != "R" || renameEntry.OldPath != "staged.txt" {
		t.Fatalf("unexpected rename status: %+v", renameEntry)
	}

	bracketDiff, err := GetWorkingFileDiff(repo, bracketEntry.Path, "", bracketEntry.Status, false, false)
	if err != nil || bracketDiff.Additions != 1 {
		t.Fatalf("expected +1 for bracket pathspec file, got %+v, err=%v", bracketDiff, err)
	}

	renameDiff, err := GetWorkingFileDiff(repo, renameEntry.Path, renameEntry.OldPath, renameEntry.Status, false, false)
	if err != nil {
		t.Fatalf("GetWorkingFileDiff rename failed: %v", err)
	}
	if renameDiff.Additions != 1 || renameDiff.Deletions != 1 {
		t.Fatalf("expected +1 -1 on renamed modified file, got %+v", renameDiff)
	}

	// Verify commit history + root commit + merge commit details & diffs.
	commits, err = GetCommits(repo, 0, 50, "")
	if err != nil {
		t.Fatalf("GetCommits failed: %v", err)
	}
	if len(commits) != 3 {
		t.Fatalf("expected 3 commits, got %d", len(commits))
	}

	mergeDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail merge failed: %v", err)
	}
	if len(mergeDetail.Files) != 1 || mergeDetail.Files[0].Path != "feature.txt" || mergeDetail.Files[0].Additions != 1 {
		t.Fatalf("unexpected merge detail: %+v", mergeDetail)
	}

	mergeFileDiff, err := GetCommitFileDiff(repo, commits[0].Hash, "feature.txt", "", false, false)
	if err != nil {
		t.Fatalf("GetCommitFileDiff merge failed: %v", err)
	}
	if mergeFileDiff.Additions != 1 {
		t.Fatalf("expected 1 addition in merge commit diff, got %+v", mergeFileDiff)
	}

	// Root commit (oldest).
	rootDetail, err := GetCommitDetail(repo, commits[len(commits)-1].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail root failed: %v", err)
	}
	if rootDetail.Body != "Body paragraph here." || len(rootDetail.Files) != 3 {
		t.Fatalf("unexpected root detail: %+v", rootDetail)
	}

	rootFileDiff, err := GetCommitFileDiff(repo, commits[len(commits)-1].Hash, "staged.txt", "", false, false)
	if err != nil {
		t.Fatalf("GetCommitFileDiff root failed: %v", err)
	}
	if rootFileDiff.Additions != 6 {
		t.Fatalf("expected 6 additions in root commit diff, got %+v", rootFileDiff)
	}

	// Grep query filter.
	filtered, err := GetCommits(repo, 0, 50, "initial")
	if err != nil || len(filtered) != 1 {
		t.Fatalf("expected 1 filtered commit, got %+v, err=%v", filtered, err)
	}
}
