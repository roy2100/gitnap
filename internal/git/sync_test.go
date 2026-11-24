package git

import (
	"path/filepath"
	"testing"
)

func setupRemotePair(t *testing.T) (remote string, localA string, localB string) {
	t.Helper()
	base := t.TempDir()
	remote = filepath.Join(base, "remote.git")
	localA = filepath.Join(base, "localA")
	localB = filepath.Join(base, "localB")

	runTestGit(t, base, "init", "--bare", "-b", "main", remote)
	runTestGit(t, base, "clone", remote, localA)
	runTestGit(t, localA, "config", "user.name", "TesterA")
	runTestGit(t, localA, "config", "user.email", "testera@example.com")
	runTestGit(t, localA, "checkout", "-b", "main")
	writeTestFile(t, localA, "README.md", "hello\n")
	runTestGit(t, localA, "add", "README.md")
	runTestGit(t, localA, "commit", "-m", "feat: initial")
	runTestGit(t, localA, "push", "-u", "origin", "main")

	runTestGit(t, base, "clone", remote, localB)
	runTestGit(t, localB, "config", "user.name", "TesterB")
	runTestGit(t, localB, "config", "user.email", "testerb@example.com")
	return remote, localA, localB
}

func TestSyncLifecycleFetchPullPushAndIncoming(t *testing.T) {
	_, localA, localB := setupRemotePair(t)

	// Initially clean and synced.
	info, err := GetRepoInfo(localA)
	if err != nil {
		t.Fatalf("GetRepoInfo failed: %v", err)
	}
	if !info.Sync.HasUpstream || info.Sync.Upstream != "origin/main" || info.Sync.Remote != "origin" {
		t.Fatalf("unexpected sync status: %+v", info.Sync)
	}
	if info.Sync.Ahead != 0 || info.Sync.Behind != 0 {
		t.Fatalf("expected 0 ahead/behind, got %+v", info.Sync)
	}

	// Create 1 local unpushed commit in localA.
	writeTestFile(t, localA, "local.txt", "local change\n")
	runTestGit(t, localA, "add", "local.txt")
	runTestGit(t, localA, "commit", "-m", "feat: local unpushed")

	info, err = GetRepoInfo(localA)
	if err != nil {
		t.Fatalf("GetRepoInfo failed: %v", err)
	}
	if info.Sync.Ahead != 1 || info.Sync.Behind != 0 {
		t.Fatalf("expected ahead=1 behind=0, got %+v", info.Sync)
	}

	commits, err := GetCommits(localA, 0, 20, "")
	if err != nil || len(commits) != 2 {
		t.Fatalf("unexpected commits: %+v, err=%v", commits, err)
	}
	if !commits[0].Unpushed || commits[1].Unpushed {
		t.Fatalf("expected only newest commit marked Unpushed, got %+v", commits)
	}

	// Push localA -> remote.
	info, err = PushBranch(localA)
	if err != nil {
		t.Fatalf("PushBranch failed: %v", err)
	}
	if info.Sync.Ahead != 0 || info.Sync.Behind != 0 {
		t.Fatalf("expected 0 ahead/behind after push, got %+v", info.Sync)
	}

	// From localB, pull then push a new commit to remote.
	runTestGit(t, localB, "pull")
	writeTestFile(t, localB, "remote.txt", "from B\n")
	runTestGit(t, localB, "add", "remote.txt")
	runTestGit(t, localB, "commit", "-m", "feat: remote incoming commit")
	runTestGit(t, localB, "push")

	// Before fetch, localA doesn't know about remote commit yet.
	incoming, err := GetIncomingCommits(localA)
	if err != nil || len(incoming) != 0 {
		t.Fatalf("expected 0 incoming before fetch, got %+v, err=%v", incoming, err)
	}

	// Fetch in localA -> should detect Behind=1 and 1 incoming commit.
	info, err = FetchRemote(localA)
	if err != nil {
		t.Fatalf("FetchRemote failed: %v", err)
	}
	if info.Sync.Behind != 1 || info.Sync.Ahead != 0 {
		t.Fatalf("expected behind=1 ahead=0 after fetch, got %+v", info.Sync)
	}

	incoming, err = GetIncomingCommits(localA)
	if err != nil || len(incoming) != 1 {
		t.Fatalf("expected 1 incoming commit after fetch, got %+v, err=%v", incoming, err)
	}
	if incoming[0].Subject != "feat: remote incoming commit" {
		t.Fatalf("unexpected incoming subject: %+v", incoming[0])
	}

	// Incoming commit detail & diff should be inspectable before pulling.
	detail, err := GetCommitDetail(localA, incoming[0].Hash)
	if err != nil || len(detail.Files) != 1 || detail.Files[0].Path != "remote.txt" {
		t.Fatalf("expected inspectable incoming commit detail, got %+v, err=%v", detail, err)
	}

	// Pull in localA -> Behind=0 and incoming empty.
	info, err = PullBranch(localA)
	if err != nil {
		t.Fatalf("PullBranch failed: %v", err)
	}
	if info.Sync.Behind != 0 || info.Sync.Ahead != 0 {
		t.Fatalf("expected 0 ahead/behind after pull, got %+v", info.Sync)
	}
	incoming, err = GetIncomingCommits(localA)
	if err != nil || len(incoming) != 0 {
		t.Fatalf("expected 0 incoming after pull, got %+v, err=%v", incoming, err)
	}
}

func TestPublishUnpublishedBranch(t *testing.T) {
	_, localA, _ := setupRemotePair(t)

	runTestGit(t, localA, "checkout", "-b", "topic")
	writeTestFile(t, localA, "topic.txt", "topic\n")
	runTestGit(t, localA, "add", "topic.txt")
	runTestGit(t, localA, "commit", "-m", "feat: topic commit")

	info, err := GetRepoInfo(localA)
	if err != nil {
		t.Fatalf("GetRepoInfo failed: %v", err)
	}
	if info.Sync.HasUpstream || info.Sync.Remote != "origin" {
		t.Fatalf("expected HasUpstream=false and Remote=origin, got %+v", info.Sync)
	}

	// Only the topic commit (not main's commit already on origin) should be marked Unpushed.
	commits, err := GetCommits(localA, 0, 20, "")
	if err != nil || len(commits) != 2 {
		t.Fatalf("unexpected commits: %+v, err=%v", commits, err)
	}
	if !commits[0].Unpushed || commits[1].Unpushed {
		t.Fatalf("expected only topic commit Unpushed, got %+v", commits)
	}

	// PushBranch should publish with -u origin topic.
	info, err = PushBranch(localA)
	if err != nil {
		t.Fatalf("PushBranch publish failed: %v", err)
	}
	if !info.Sync.HasUpstream || info.Sync.Upstream != "origin/topic" {
		t.Fatalf("expected upstream origin/topic after publish, got %+v", info.Sync)
	}

	commits, err = GetCommits(localA, 0, 20, "")
	if err != nil {
		t.Fatalf("GetCommits failed: %v", err)
	}
	if commits[0].Unpushed {
		t.Fatalf("expected topic commit pushed after publish, got %+v", commits[0])
	}
}
