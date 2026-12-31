package git

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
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

func TestGetCommitDetailVariants(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")

	// Root commit with a CJK filename.
	writeTestFile(t, repo, "hello.txt", "a\nb\nc\n")
	writeTestFile(t, repo, "dir/中文 文件.md", "x\ny\n")
	runTestGit(t, repo, "add", ".")
	runTestGit(t, repo, "commit", "-m", "feat: root\n\nRoot body.")

	commits, err := GetCommits(repo, 0, 50, "")
	if err != nil || len(commits) != 1 {
		t.Fatalf("expected 1 commit, got %+v, err=%v", commits, err)
	}
	rootDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail root failed: %v", err)
	}
	if rootDetail.Subject != "feat: root" || rootDetail.Body != "Root body." {
		t.Fatalf("unexpected root metadata: %+v", rootDetail)
	}
	if len(rootDetail.Files) != 2 {
		t.Fatalf("expected 2 root files, got %+v", rootDetail.Files)
	}
	foundCJK := false
	for _, f := range rootDetail.Files {
		if f.Path == "dir/中文 文件.md" {
			foundCJK = true
			if f.Status != "A" || f.Additions != 2 {
				t.Fatalf("unexpected CJK file entry: %+v", f)
			}
		}
	}
	if !foundCJK {
		t.Fatalf("CJK file missing from root detail: %+v", rootDetail.Files)
	}
	if rootDetail.Additions != 5 || rootDetail.Deletions != 0 {
		t.Fatalf("unexpected root totals: +%d -%d", rootDetail.Additions, rootDetail.Deletions)
	}

	// Normal modify commit.
	writeTestFile(t, repo, "hello.txt", "a\nb2\nc\nd\n")
	runTestGit(t, repo, "add", "hello.txt")
	runTestGit(t, repo, "commit", "-m", "fix: tweak")
	commits, _ = GetCommits(repo, 0, 50, "")
	normalDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail normal failed: %v", err)
	}
	if len(normalDetail.Files) != 1 {
		t.Fatalf("expected 1 file, got %+v", normalDetail.Files)
	}
	nf := normalDetail.Files[0]
	if nf.Path != "hello.txt" || nf.Status != "M" || nf.Additions != 2 || nf.Deletions != 1 {
		t.Fatalf("unexpected normal file entry: %+v", nf)
	}

	// Rename commit with a content change.
	runTestGit(t, repo, "mv", "hello.txt", "greet.txt")
	writeTestFile(t, repo, "greet.txt", "a\nb2\nc\nd\ne\n")
	runTestGit(t, repo, "add", "-A")
	runTestGit(t, repo, "commit", "-m", "refactor: rename")
	commits, _ = GetCommits(repo, 0, 50, "")
	renameDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail rename failed: %v", err)
	}
	if len(renameDetail.Files) != 1 {
		t.Fatalf("expected 1 renamed file, got %+v", renameDetail.Files)
	}
	rf := renameDetail.Files[0]
	if rf.Status != "R" || rf.Path != "greet.txt" || rf.OldPath != "hello.txt" {
		t.Fatalf("unexpected rename entry: %+v", rf)
	}
	if rf.Additions != 1 || rf.Deletions != 0 {
		t.Fatalf("unexpected rename stats: %+v", rf)
	}
	renameDiff, err := GetCommitFileDiff(repo, commits[0].Hash, "greet.txt", "hello.txt", false, false)
	if err != nil {
		t.Fatalf("GetCommitFileDiff rename failed: %v", err)
	}
	if renameDiff.Additions != 1 {
		t.Fatalf("expected +1 rename diff, got %+v", renameDiff)
	}

	// Binary commit.
	writeTestFile(t, repo, "logo.bin", string([]byte{0x00, 0x01, 0x02, 0x03, 0x04}))
	runTestGit(t, repo, "add", "logo.bin")
	runTestGit(t, repo, "commit", "-m", "feat: binary")
	commits, _ = GetCommits(repo, 0, 50, "")
	binDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail binary failed: %v", err)
	}
	if len(binDetail.Files) != 1 || !binDetail.Files[0].IsBinary {
		t.Fatalf("expected binary file entry, got %+v", binDetail.Files)
	}
	binDiff, err := GetCommitFileDiff(repo, commits[0].Hash, "logo.bin", "", false, false)
	if err != nil {
		t.Fatalf("GetCommitFileDiff binary failed: %v", err)
	}
	if !binDiff.IsBinary {
		t.Fatalf("expected IsBinary=true, got %+v", binDiff)
	}

	// Empty commit.
	runTestGit(t, repo, "commit", "--allow-empty", "-m", "chore: empty")
	commits, _ = GetCommits(repo, 0, 50, "")
	emptyDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail empty failed: %v", err)
	}
	if len(emptyDetail.Files) != 0 || emptyDetail.Additions != 0 || emptyDetail.Deletions != 0 {
		t.Fatalf("expected no files for empty commit, got %+v", emptyDetail)
	}
	if emptyDetail.Subject != "chore: empty" {
		t.Fatalf("unexpected empty subject: %+v", emptyDetail)
	}

	// Merge commit (--first-parent -m shows changes vs first parent).
	runTestGit(t, repo, "checkout", "-b", "feature2")
	writeTestFile(t, repo, "feature2.txt", "f\n")
	runTestGit(t, repo, "add", ".")
	runTestGit(t, repo, "commit", "-m", "feat: branch work")
	runTestGit(t, repo, "checkout", "main")
	runTestGit(t, repo, "merge", "--no-ff", "feature2", "-m", "merge: feature2")
	commits, _ = GetCommits(repo, 0, 50, "")
	mergeDetail, err := GetCommitDetail(repo, commits[0].Hash)
	if err != nil {
		t.Fatalf("GetCommitDetail merge failed: %v", err)
	}
	if len(mergeDetail.Files) != 1 || mergeDetail.Files[0].Path != "feature2.txt" || mergeDetail.Files[0].Additions != 1 {
		t.Fatalf("unexpected merge detail: %+v", mergeDetail)
	}
}

func TestGetCommitFileDiffBoundedBailout(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")

	var b strings.Builder
	const lines = 15000
	for i := 0; i < lines; i++ {
		b.WriteString("line content here\n")
	}
	writeTestFile(t, repo, "big.txt", b.String())
	runTestGit(t, repo, "add", ".")
	runTestGit(t, repo, "commit", "-m", "feat: big file")

	commits, err := GetCommits(repo, 0, 50, "")
	if err != nil || len(commits) != 1 {
		t.Fatalf("expected 1 commit, got %+v, err=%v", commits, err)
	}

	blocked, err := GetCommitFileDiff(repo, commits[0].Hash, "big.txt", "", false, false)
	if err != nil {
		t.Fatalf("bounded diff failed: %v", err)
	}
	if !blocked.IsTooLarge || len(blocked.Hunks) != 0 {
		t.Fatalf("expected IsTooLarge with no hunks, got %+v", blocked)
	}

	forced, err := GetCommitFileDiff(repo, commits[0].Hash, "big.txt", "", false, true)
	if err != nil {
		t.Fatalf("forceLoad diff failed: %v", err)
	}
	if forced.IsTooLarge || forced.Additions != lines {
		t.Fatalf("expected +%d additions with forceLoad, got %+v", lines, forced)
	}
}

func TestGetRepoSnapshotMatchesChangesAndDetached(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")

	// Unborn HEAD snapshot.
	snap, err := GetRepoSnapshot(repo)
	if err != nil {
		t.Fatalf("GetRepoSnapshot unborn failed: %v", err)
	}
	if snap.Info.HasCommits || snap.Info.Branch != "main" || snap.Info.ChangedCount != 0 || len(snap.Changes) != 0 {
		t.Fatalf("unexpected unborn snapshot: %+v", snap)
	}

	writeTestFile(t, repo, "a.txt", "line1\n")
	runTestGit(t, repo, "add", "a.txt")
	runTestGit(t, repo, "commit", "-m", "feat: init")
	headOID := strings.TrimSpace(runTestGit(t, repo, "rev-parse", "--short=7", "HEAD"))

	// Rename + untracked file.
	runTestGit(t, repo, "mv", "a.txt", "b.txt")
	writeTestFile(t, repo, "untracked.txt", "hello\n")

	snap, err = GetRepoSnapshot(repo)
	if err != nil {
		t.Fatalf("GetRepoSnapshot failed: %v", err)
	}
	wantChanges, err := GetWorkingChanges(repo)
	if err != nil {
		t.Fatalf("GetWorkingChanges failed: %v", err)
	}
	if len(snap.Changes) != len(wantChanges) || snap.Info.ChangedCount != len(wantChanges) {
		t.Fatalf("snapshot changes %+v != working changes %+v", snap.Changes, wantChanges)
	}
	for i := range wantChanges {
		if snap.Changes[i] != wantChanges[i] {
			t.Fatalf("change[%d] mismatch: snapshot=%+v want=%+v", i, snap.Changes[i], wantChanges[i])
		}
	}

	// Detached HEAD snapshot.
	runTestGit(t, repo, "commit", "-am", "feat: move")
	runTestGit(t, repo, "checkout", "--detach", "HEAD~1")
	detSnap, err := GetRepoSnapshot(repo)
	if err != nil {
		t.Fatalf("GetRepoSnapshot detached failed: %v", err)
	}
	if !detSnap.Info.IsDetached || !detSnap.Info.HasCommits || detSnap.Info.Branch != "HEAD detached at "+headOID {
		t.Fatalf("unexpected detached snapshot info: %+v (want short=%s)", detSnap.Info, headOID)
	}
}

func TestGetWorkingFileDiffStaleUntrackedAfterExternalCommit(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	writeTestFile(t, repo, "init.txt", "init\n")
	runTestGit(t, repo, "add", "init.txt")
	runTestGit(t, repo, "commit", "-m", "feat: initial")

	// Agent creates a new file (previously untracked "?"), then commits it externally.
	writeTestFile(t, repo, "agent.txt", "generated line 1\ngenerated line 2\n")
	runTestGit(t, repo, "add", "agent.txt")
	runTestGit(t, repo, "commit", "-m", "feat: agent commit")

	// Calling GetWorkingFileDiff with stale status "?" must detect it is now tracked
	// and return an empty diff against HEAD instead of treating it as untracked.
	diff, err := GetWorkingFileDiff(repo, "agent.txt", "", "?", false, false)
	if err != nil {
		t.Fatalf("GetWorkingFileDiff stale untracked failed: %v", err)
	}
	if len(diff.Hunks) != 0 || diff.Additions != 0 || diff.Deletions != 0 {
		t.Fatalf("expected empty diff for externally committed file, got %+v", diff)
	}
}

func TestGetWorkingFileDiffContextCanceled(t *testing.T) {
	repo := t.TempDir()
	runTestGit(t, repo, "init", "-b", "main")
	writeTestFile(t, repo, "a.txt", "hello\n")

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	_, err := GetWorkingFileDiffContext(ctx, repo, "a.txt", "", "?", false, false)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}

func TestRunGitWithTimeoutEnforcesDeadlineOnBackgroundContext(t *testing.T) {
	repo := t.TempDir()
	_, err := runGitWithTimeout(context.Background(), repo, time.Nanosecond, nil, "status")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected context.DeadlineExceeded with background ctx and 1ns timeout, got %v", err)
	}
}
