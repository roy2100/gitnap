package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// RepoEntry represents a persisted local Git repository.
type RepoEntry struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	AddedAt string `json:"addedAt"`
}

// Config holds the persisted list of repositories, active selection, and UI preferences.
type Config struct {
	Repos            []RepoEntry `json:"repos"`
	ActiveRepo       string      `json:"activeRepo"`
	DiffViewMode     string      `json:"diffViewMode,omitempty"`
	IgnoreWhitespace bool        `json:"ignoreWhitespace,omitempty"`
	WindowWidth      int         `json:"windowWidth,omitempty"`
	WindowHeight     int         `json:"windowHeight,omitempty"`
}

// Store persists Config atomically to a JSON file on disk.
type Store struct {
	mu   sync.Mutex
	path string
}

// NewDefaultStore returns a Store backed by <UserConfigDir>/gitnap/config.json.
func NewDefaultStore() (*Store, error) {
	configDir, err := os.UserConfigDir()
	if err != nil {
		return nil, fmt.Errorf("resolve user config dir: %w", err)
	}
	return NewStore(filepath.Join(configDir, "gitnap", "config.json")), nil
}

// NewStore returns a Store using the provided config file path.
func NewStore(configPath string) *Store {
	return &Store{path: configPath}
}

// Load reads the persisted configuration, returning an empty Config if none exists yet.
func (s *Store) Load() (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadUnlocked()
}

func (s *Store) loadUnlocked() (Config, error) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Config{Repos: []RepoEntry{}}, nil
		}
		return Config{}, fmt.Errorf("read config %s: %w", s.path, err)
	}

	var cfg Config
	if len(data) > 0 {
		if err := json.Unmarshal(data, &cfg); err != nil {
			return Config{}, fmt.Errorf("decode config %s: %w", s.path, err)
		}
	}
	if cfg.Repos == nil {
		cfg.Repos = []RepoEntry{}
	}
	return cfg, nil
}

// Save writes cfg atomically using a temporary file in the target directory.
func (s *Store) Save(cfg Config) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveUnlocked(cfg)
}

func (s *Store) saveUnlocked(cfg Config) error {
	if cfg.Repos == nil {
		cfg.Repos = []RepoEntry{}
	}

	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create config dir %s: %w", dir, err)
	}

	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	data = append(data, '\n')

	tmp, err := os.CreateTemp(dir, "config-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp config file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp config: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp config: %w", err)
	}
	if err := os.Rename(tmpPath, s.path); err != nil {
		return fmt.Errorf("replace config %s: %w", s.path, err)
	}
	cleanup = false
	return nil
}

// AddRepo inserts or updates a repository entry and sets it as ActiveRepo.
func (s *Store) AddRepo(repoPath, name string) (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cleanPath := filepath.Clean(repoPath)
	if name == "" {
		name = filepath.Base(cleanPath)
	}

	cfg, err := s.loadUnlocked()
	if err != nil {
		return Config{}, err
	}

	found := false
	for i := range cfg.Repos {
		if filepath.Clean(cfg.Repos[i].Path) == cleanPath {
			cfg.Repos[i].Path = cleanPath
			cfg.Repos[i].Name = name
			found = true
			break
		}
	}
	if !found {
		cfg.Repos = append(cfg.Repos, RepoEntry{
			Path:    cleanPath,
			Name:    name,
			AddedAt: time.Now().UTC().Format(time.RFC3339),
		})
	}
	cfg.ActiveRepo = cleanPath

	if err := s.saveUnlocked(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// RemoveRepo removes a repository from the list and updates ActiveRepo if needed.
func (s *Store) RemoveRepo(repoPath string) (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cleanPath := filepath.Clean(repoPath)
	cfg, err := s.loadUnlocked()
	if err != nil {
		return Config{}, err
	}

	filtered := make([]RepoEntry, 0, len(cfg.Repos))
	for _, r := range cfg.Repos {
		if filepath.Clean(r.Path) != cleanPath {
			filtered = append(filtered, r)
		}
	}
	cfg.Repos = filtered

	if filepath.Clean(cfg.ActiveRepo) == cleanPath {
		if len(cfg.Repos) > 0 {
			cfg.ActiveRepo = cfg.Repos[0].Path
		} else {
			cfg.ActiveRepo = ""
		}
	}

	if err := s.saveUnlocked(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// SetActiveRepo updates ActiveRepo to an existing tracked repository path.
func (s *Store) SetActiveRepo(repoPath string) (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cleanPath := filepath.Clean(repoPath)
	cfg, err := s.loadUnlocked()
	if err != nil {
		return Config{}, err
	}

	exists := false
	for _, r := range cfg.Repos {
		if filepath.Clean(r.Path) == cleanPath {
			exists = true
			cleanPath = r.Path
			break
		}
	}
	if !exists {
		return Config{}, fmt.Errorf("repository %s is not configured", cleanPath)
	}

	cfg.ActiveRepo = cleanPath
	if err := s.saveUnlocked(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// SetDiffPreferences updates the persisted diff view mode and whitespace setting.
func (s *Store) SetDiffPreferences(viewMode string, ignoreWhitespace bool) (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if viewMode != "split" {
		viewMode = "unified"
	}

	cfg, err := s.loadUnlocked()
	if err != nil {
		return Config{}, err
	}

	cfg.DiffViewMode = viewMode
	cfg.IgnoreWhitespace = ignoreWhitespace

	if err := s.saveUnlocked(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// SetWindowSize persists the window dimensions when valid and changed.
func (s *Store) SetWindowSize(width, height int) (Config, error) {
	if width <= 0 || height <= 0 {
		return Config{}, fmt.Errorf("invalid window size: %dx%d", width, height)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, err := s.loadUnlocked()
	if err != nil {
		return Config{}, err
	}

	if cfg.WindowWidth == width && cfg.WindowHeight == height {
		return cfg, nil
	}

	cfg.WindowWidth = width
	cfg.WindowHeight = height

	if err := s.saveUnlocked(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}
