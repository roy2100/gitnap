package watcher

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func setupFakeRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, sub := range []string{
		".git/refs/heads",
		".git/refs/remotes",
		".git/objects",
		"src",
		"node_modules/pkg",
	} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, ".git/HEAD"), []byte("ref: refs/heads/main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestWatcherCoalescesWorktreeWrites(t *testing.T) {
	repo := setupFakeRepo(t)
	mgr := NewManager(Config{
		Debounce: 60 * time.Millisecond,
		MaxWait:  300 * time.Millisecond,
	})
	defer mgr.Close()

	events, unsub, err := mgr.Subscribe(repo)
	if err != nil {
		t.Fatalf("Subscribe failed: %v", err)
	}
	defer unsub()

	// Burst of 8 rapid writes should coalesce into a single worktree event.
	for i := 0; i < 8; i++ {
		p := filepath.Join(repo, "src", fmt.Sprintf("file_%d.ts", i))
		if err := os.WriteFile(p, []byte("export const x = 1;\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	select {
	case ev := <-events:
		if ev.Kind != KindWorktree {
			t.Fatalf("expected KindWorktree, got %q", ev.Kind)
		}
		if ev.Generation != 1 {
			t.Fatalf("expected generation 1, got %d", ev.Generation)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for coalesced worktree event")
	}

	// No extra duplicate event should arrive immediately after.
	select {
	case extra := <-events:
		t.Fatalf("expected coalesced single event, got extra %+v", extra)
	case <-time.After(120 * time.Millisecond):
	}
}

func TestWatcherClassifiesGitMetadataOverWorktree(t *testing.T) {
	repo := setupFakeRepo(t)
	mgr := NewManager(Config{
		Debounce: 60 * time.Millisecond,
		MaxWait:  300 * time.Millisecond,
	})
	defer mgr.Close()

	events, unsub, err := mgr.Subscribe(repo)
	if err != nil {
		t.Fatalf("Subscribe failed: %v", err)
	}
	defer unsub()

	// Trigger both a worktree write and a .git/HEAD update within one debounce window.
	if err := os.WriteFile(filepath.Join(repo, "src/app.ts"), []byte("v2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".git/HEAD"), []byte("ref: refs/heads/feat\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	select {
	case ev := <-events:
		if ev.Kind != KindGit {
			t.Fatalf("expected KindGit to win coalescing over KindWorktree, got %q", ev.Kind)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for git event")
	}
}

func TestWatcherIgnoresLockFilesAndIgnoredDirs(t *testing.T) {
	repo := setupFakeRepo(t)
	mgr := NewManager(Config{
		Debounce: 40 * time.Millisecond,
		MaxWait:  150 * time.Millisecond,
	})
	defer mgr.Close()

	events, unsub, err := mgr.Subscribe(repo)
	if err != nil {
		t.Fatalf("Subscribe failed: %v", err)
	}
	defer unsub()

	if err := os.WriteFile(filepath.Join(repo, ".git/index.lock"), []byte("lock"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "node_modules/pkg/index.js"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	select {
	case ev := <-events:
		t.Fatalf("expected lock file and node_modules writes to be ignored, got %+v", ev)
	case <-time.After(180 * time.Millisecond):
	}
}
