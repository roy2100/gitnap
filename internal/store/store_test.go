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

func TestStoreDiffPreferences(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	s := NewStore(cfgPath)

	// Default config starts with empty DiffViewMode and IgnoreWhitespace=false.
	cfg, err := s.Load()
	if err != nil {
		t.Fatalf("Load() initial failed: %v", err)
	}
	if cfg.DiffViewMode != "" || cfg.IgnoreWhitespace {
		t.Fatalf("expected default diff preferences, got %+v", cfg)
	}

	// SetDiffPreferences persists split mode and ignoreWhitespace=true.
	cfg, err = s.SetDiffPreferences("split", true)
	if err != nil {
		t.Fatalf("SetDiffPreferences failed: %v", err)
	}
	if cfg.DiffViewMode != "split" || !cfg.IgnoreWhitespace {
		t.Fatalf("unexpected preferences returned: %+v", cfg)
	}

	reloaded, err := s.Load()
	if err != nil {
		t.Fatalf("Load() after SetDiffPreferences failed: %v", err)
	}
	if reloaded.DiffViewMode != "split" || !reloaded.IgnoreWhitespace {
		t.Fatalf("expected persisted preferences after reload, got %+v", reloaded)
	}

	// Repo mutations preserve diff preferences.
	if _, err := s.AddRepo("/tmp/repo-a", "repo-a"); err != nil {
		t.Fatalf("AddRepo failed: %v", err)
	}
	if _, err := s.AddRepo("/tmp/repo-b", "repo-b"); err != nil {
		t.Fatalf("AddRepo second failed: %v", err)
	}
	if _, err := s.SetActiveRepo("/tmp/repo-a"); err != nil {
		t.Fatalf("SetActiveRepo failed: %v", err)
	}
	if _, err := s.RemoveRepo("/tmp/repo-b"); err != nil {
		t.Fatalf("RemoveRepo failed: %v", err)
	}

	afterRepoOps, err := s.Load()
	if err != nil {
		t.Fatalf("Load() after repo ops failed: %v", err)
	}
	if afterRepoOps.DiffViewMode != "split" || !afterRepoOps.IgnoreWhitespace {
		t.Fatalf("expected repo ops to preserve diff preferences, got %+v", afterRepoOps)
	}

	// Invalid or empty viewMode normalizes to "unified".
	for _, invalid := range []string{"invalid", ""} {
		cfg, err = s.SetDiffPreferences(invalid, false)
		if err != nil {
			t.Fatalf("SetDiffPreferences(%q) failed: %v", invalid, err)
		}
		if cfg.DiffViewMode != "unified" || cfg.IgnoreWhitespace {
			t.Fatalf("expected unified/false for %q, got %+v", invalid, cfg)
		}
	}
}

func TestStoreWindowSize(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	s := NewStore(cfgPath)

	// Default config starts with zero window dimensions.
	cfg, err := s.Load()
	if err != nil {
		t.Fatalf("Load() initial failed: %v", err)
	}
	if cfg.WindowWidth != 0 || cfg.WindowHeight != 0 {
		t.Fatalf("expected zero initial window dimensions, got %+v", cfg)
	}

	// SetWindowSize persists valid dimensions.
	cfg, err = s.SetWindowSize(1440, 900)
	if err != nil {
		t.Fatalf("SetWindowSize failed: %v", err)
	}
	if cfg.WindowWidth != 1440 || cfg.WindowHeight != 900 {
		t.Fatalf("unexpected window dimensions returned: %+v", cfg)
	}

	reloaded, err := s.Load()
	if err != nil {
		t.Fatalf("Load() after SetWindowSize failed: %v", err)
	}
	if reloaded.WindowWidth != 1440 || reloaded.WindowHeight != 900 {
		t.Fatalf("expected persisted window dimensions 1440x900, got %+v", reloaded)
	}

	// Repeating the same dimensions succeeds cleanly.
	cfg, err = s.SetWindowSize(1440, 900)
	if err != nil {
		t.Fatalf("SetWindowSize repeat failed: %v", err)
	}
	if cfg.WindowWidth != 1440 || cfg.WindowHeight != 900 {
		t.Fatalf("unexpected dimensions on repeat: %+v", cfg)
	}

	// Invalid dimensions return an error and keep persisted dimensions intact.
	for _, invalid := range [][2]int{{0, 800}, {1200, 0}, {-100, 600}} {
		if _, err := s.SetWindowSize(invalid[0], invalid[1]); err == nil {
			t.Fatalf("expected error for invalid dimensions %dx%d", invalid[0], invalid[1])
		}
	}
	afterInvalid, err := s.Load()
	if err != nil {
		t.Fatalf("Load() after invalid SetWindowSize failed: %v", err)
	}
	if afterInvalid.WindowWidth != 1440 || afterInvalid.WindowHeight != 900 {
		t.Fatalf("expected invalid SetWindowSize not to overwrite 1440x900, got %+v", afterInvalid)
	}

	// Subsequent repo and diff preference mutations preserve window dimensions.
	if _, err := s.AddRepo("/tmp/repo-a", "repo-a"); err != nil {
		t.Fatalf("AddRepo failed: %v", err)
	}
	if _, err := s.AddRepo("/tmp/repo-b", "repo-b"); err != nil {
		t.Fatalf("AddRepo second failed: %v", err)
	}
	if _, err := s.SetActiveRepo("/tmp/repo-a"); err != nil {
		t.Fatalf("SetActiveRepo failed: %v", err)
	}
	if _, err := s.RemoveRepo("/tmp/repo-b"); err != nil {
		t.Fatalf("RemoveRepo failed: %v", err)
	}
	if _, err := s.SetDiffPreferences("split", true); err != nil {
		t.Fatalf("SetDiffPreferences failed: %v", err)
	}

	afterMutations, err := s.Load()
	if err != nil {
		t.Fatalf("Load() after mutations failed: %v", err)
	}
	if afterMutations.WindowWidth != 1440 || afterMutations.WindowHeight != 900 {
		t.Fatalf("expected mutations to preserve 1440x900, got %+v", afterMutations)
	}
}
