package store

import (
	"path/filepath"
	"testing"
)

func TestStoreLifecycle(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "nested", "config.json")
	s := NewStore(cfgPath)

	// Initial load when file does not exist returns empty config.
	cfg, err := s.Load()
	if err != nil {
		t.Fatalf("Load() initial failed: %v", err)
	}
	if len(cfg.Repos) != 0 || cfg.ActiveRepo != "" {
		t.Fatalf("expected empty config, got %+v", cfg)
	}

	// Add first repo.
	cfg, err = s.AddRepo("/tmp/repo-a/", "repo-a")
	if err != nil {
		t.Fatalf("AddRepo repo-a failed: %v", err)
	}
	if len(cfg.Repos) != 1 || cfg.ActiveRepo != "/tmp/repo-a" {
		t.Fatalf("unexpected config after first add: %+v", cfg)
	}
	if cfg.Repos[0].AddedAt == "" {
		t.Fatalf("expected non-empty AddedAt")
	}

	// Add second repo; ActiveRepo switches to second.
	cfg, err = s.AddRepo("/tmp/repo-b", "")
	if err != nil {
		t.Fatalf("AddRepo repo-b failed: %v", err)
	}
	if len(cfg.Repos) != 2 || cfg.ActiveRepo != "/tmp/repo-b" || cfg.Repos[1].Name != "repo-b" {
		t.Fatalf("unexpected config after second add: %+v", cfg)
	}

	// Adding existing path deduplicates and activates it.
	cfg, err = s.AddRepo("/tmp/repo-a", "Repo A")
	if err != nil {
		t.Fatalf("AddRepo duplicate failed: %v", err)
	}
	if len(cfg.Repos) != 2 || cfg.ActiveRepo != "/tmp/repo-a" || cfg.Repos[0].Name != "Repo A" {
		t.Fatalf("unexpected config after duplicate add: %+v", cfg)
	}

	// SetActiveRepo to second repo.
	cfg, err = s.SetActiveRepo("/tmp/repo-b")
	if err != nil {
		t.Fatalf("SetActiveRepo failed: %v", err)
	}
	if cfg.ActiveRepo != "/tmp/repo-b" {
		t.Fatalf("expected ActiveRepo /tmp/repo-b, got %s", cfg.ActiveRepo)
	}

	// SetActiveRepo to unknown repo returns error.
	if _, err := s.SetActiveRepo("/tmp/missing"); err == nil {
		t.Fatalf("expected error for unknown repo")
	}

	// Remove active repo falls back to remaining repo.
	cfg, err = s.RemoveRepo("/tmp/repo-b")
	if err != nil {
		t.Fatalf("RemoveRepo failed: %v", err)
	}
	if len(cfg.Repos) != 1 || cfg.ActiveRepo != "/tmp/repo-a" {
		t.Fatalf("unexpected config after remove: %+v", cfg)
	}

	// Reload from disk confirms persistence.
	reloaded, err := s.Load()
	if err != nil {
		t.Fatalf("Load() reload failed: %v", err)
	}
	if len(reloaded.Repos) != 1 || reloaded.ActiveRepo != "/tmp/repo-a" || reloaded.Repos[0].Name != "Repo A" {
		t.Fatalf("unexpected reloaded config: %+v", reloaded)
	}

	// Remove last repo clears ActiveRepo.
	cfg, err = s.RemoveRepo("/tmp/repo-a")
	if err != nil {
		t.Fatalf("RemoveRepo last failed: %v", err)
	}
	if len(cfg.Repos) != 0 || cfg.ActiveRepo != "" {
		t.Fatalf("expected empty config after removing last repo, got %+v", cfg)
	}
}
