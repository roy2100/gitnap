package watcher

import (
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fsnotify/fsnotify"
)

// EventKind distinguishes Git metadata mutations (commit, branch switch, fetch/pull/push)
// from working-tree file writes so clients can do targeted refreshes.
type EventKind string

const (
	KindWorktree EventKind = "worktree"
	KindGit      EventKind = "git"
)

// RepoEvent is emitted to subscribers after debouncing and coalescing bursts of FS events.
type RepoEvent struct {
	Repo       string    `json:"repo"`
	Generation int64     `json:"generation"`
	Kind       EventKind `json:"kind"`
}

// Config tunes debounce, max-wait ceiling, and directory watch caps.
type Config struct {
	Debounce        time.Duration
	MaxWait         time.Duration
	MaxWorktreeDirs int
}

func (c Config) withDefaults() Config {
	if c.Debounce <= 0 {
		c.Debounce = 350 * time.Millisecond
	}
	if c.MaxWait <= 0 {
		c.MaxWait = 1500 * time.Millisecond
	}
	if c.MaxWait < c.Debounce {
		c.MaxWait = c.Debounce
	}
	if c.MaxWorktreeDirs <= 0 {
		c.MaxWorktreeDirs = 256
	}
	return c
}

var ignoredDirs = map[string]struct{}{
	".git":         {},
	"node_modules": {},
	"dist":         {},
	"build":        {},
	"bin":          {},
	".build":       {},
	".next":        {},
	".nuxt":        {},
	".turbo":       {},
	".cache":       {},
	".venv":        {},
	"venv":         {},
	"__pycache__":  {},
	"target":       {},
	"vendor":       {},
	".task":        {},
	".idea":        {},
	".vscode":      {},
	"coverage":     {},
	".svelte-kit":  {},
	".output":      {},
}

// Manager manages on-demand per-repository watchers shared across SSE subscribers.
type Manager struct {
	cfg      Config
	mu       sync.Mutex
	closed   bool
	watchers map[string]*repoWatcher
}

// NewManager creates a watcher Manager with the provided configuration.
func NewManager(cfg Config) *Manager {
	return &Manager{
		cfg:      cfg.withDefaults(),
		watchers: make(map[string]*repoWatcher),
	}
}

// Subscribe registers a listener for repository change events. The underlying
// fsnotify watcher starts lazily on the first subscriber and stops automatically
// when the last subscriber unsubscribes.
func (m *Manager) Subscribe(repoPath string) (<-chan RepoEvent, func(), error) {
	clean := filepath.Clean(strings.TrimSpace(repoPath))

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		ch := make(chan RepoEvent)
		close(ch)
		return ch, func() {}, nil
	}

	rw, ok := m.watchers[clean]
	if !ok {
		var err error
		rw, err = startRepoWatcher(clean, m.cfg)
		if err != nil {
			return nil, nil, err
		}
		m.watchers[clean] = rw
	}

	ch := make(chan RepoEvent, 4)
	id := rw.addSubscriber(ch)

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			cur, exists := m.watchers[clean]
			if !exists || cur != rw {
				return
			}
			if rw.removeSubscriber(id) == 0 {
				delete(m.watchers, clean)
				rw.stop()
			}
		})
	}
	return ch, unsubscribe, nil
}

// Close stops all active repository watchers.
func (m *Manager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	active := make([]*repoWatcher, 0, len(m.watchers))
	for _, rw := range m.watchers {
		active = append(active, rw)
	}
	m.watchers = make(map[string]*repoWatcher)
	m.mu.Unlock()

	for _, rw := range active {
		rw.stop()
	}
}

type repoWatcher struct {
	repo         string
	gitDir       string
	cfg          Config
	fsw          *fsnotify.Watcher
	worktreeDirs int

	subMu  sync.Mutex
	nextID int64
	subs   map[int64]chan RepoEvent

	gen      atomic.Int64
	stopOnce sync.Once
	stopCh   chan struct{}
	doneCh   chan struct{}
}

func resolveGitDir(repo string) string {
	dotGit := filepath.Join(repo, ".git")
	info, err := os.Stat(dotGit)
	if err != nil {
		return ""
	}
	if info.IsDir() {
		return dotGit
	}
	// Linked worktree / submodule: `.git` is a file containing `gitdir: <path>`.
	data, err := os.ReadFile(dotGit)
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(string(data))
	if rest, ok := strings.CutPrefix(line, "gitdir:"); ok {
		dir := strings.TrimSpace(rest)
		if !filepath.IsAbs(dir) {
			dir = filepath.Join(repo, dir)
		}
		return filepath.Clean(dir)
	}
	return ""
}

func startRepoWatcher(repo string, cfg Config) (*repoWatcher, error) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}

	rw := &repoWatcher{
		repo:   repo,
		gitDir: resolveGitDir(repo),
		cfg:    cfg,
		fsw:    fsw,
		subs:   make(map[int64]chan RepoEvent),
		stopCh: make(chan struct{}),
		doneCh: make(chan struct{}),
	}

	// Priority 1: Watch Git metadata dirs so external commits/pushes/switches are always observed.
	if rw.gitDir != "" {
		rw.watchGitMetadataDirs()
	}

	// Priority 2: Watch working tree directories up to MaxWorktreeDirs.
	rw.watchWorktreeDirs()

	go rw.loop()
	return rw, nil
}

func (rw *repoWatcher) watchGitMetadataDirs() {
	_ = rw.fsw.Add(rw.gitDir)
	refsDir := filepath.Join(rw.gitDir, "refs")
	if info, err := os.Stat(refsDir); err == nil && info.IsDir() {
		added := 0
		_ = filepath.WalkDir(refsDir, func(p string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil || !d.IsDir() {
				return nil
			}
			if added >= 64 {
				return filepath.SkipDir
			}
			if err := rw.fsw.Add(p); err == nil {
				added++
			}
			return nil
		})
	}
}

func (rw *repoWatcher) watchWorktreeDirs() {
	_ = filepath.WalkDir(rw.repo, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || !d.IsDir() {
			return nil
		}
		if p != rw.repo {
			if _, ignored := ignoredDirs[d.Name()]; ignored {
				return filepath.SkipDir
			}
		}
		if rw.worktreeDirs >= rw.cfg.MaxWorktreeDirs {
			return filepath.SkipDir
		}
		if err := rw.fsw.Add(p); err == nil {
			rw.worktreeDirs++
		}
		return nil
	})
}

func (rw *repoWatcher) addSubscriber(ch chan RepoEvent) int64 {
	rw.subMu.Lock()
	defer rw.subMu.Unlock()
	rw.nextID++
	id := rw.nextID
	rw.subs[id] = ch
	return id
}

func (rw *repoWatcher) removeSubscriber(id int64) int {
	rw.subMu.Lock()
	defer rw.subMu.Unlock()
	if ch, ok := rw.subs[id]; ok {
		delete(rw.subs, id)
		close(ch)
	}
	return len(rw.subs)
}

func (rw *repoWatcher) broadcast(ev RepoEvent) {
	rw.subMu.Lock()
	defer rw.subMu.Unlock()
	for _, ch := range rw.subs {
		select {
		case ch <- ev:
		default:
			// Drop oldest queued event so slow subscribers always receive the freshest state.
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- ev:
			default:
			}
		}
	}
}

func (rw *repoWatcher) stop() {
	rw.stopOnce.Do(func() {
		close(rw.stopCh)
		_ = rw.fsw.Close()
		<-rw.doneCh
		rw.subMu.Lock()
		for id, ch := range rw.subs {
			delete(rw.subs, id)
			close(ch)
		}
		rw.subMu.Unlock()
	})
}

func isIgnoredTempFile(base string) bool {
	if base == "" || base == ".DS_Store" {
		return true
	}
	return strings.HasSuffix(base, ".lock") ||
		strings.HasSuffix(base, ".tmp") ||
		strings.HasSuffix(base, ".swp") ||
		strings.HasSuffix(base, ".swx") ||
		strings.HasSuffix(base, "~")
}

func (rw *repoWatcher) classifyEvent(ev fsnotify.Event) (EventKind, bool) {
	// Ignore pure chmod noise.
	if ev.Op == fsnotify.Chmod {
		return "", false
	}

	name := filepath.Clean(ev.Name)
	base := filepath.Base(name)
	if isIgnoredTempFile(base) {
		return "", false
	}

	if rw.gitDir != "" && (name == rw.gitDir || strings.HasPrefix(name, rw.gitDir+string(filepath.Separator))) {
		rel, err := filepath.Rel(rw.gitDir, name)
		if err != nil {
			return "", false
		}
		rel = filepath.ToSlash(rel)
		if strings.HasPrefix(rel, "objects/") || rel == "objects" ||
			strings.HasPrefix(rel, "logs/") || rel == "logs" ||
			strings.HasPrefix(rel, "hooks/") || rel == "hooks" ||
			strings.HasPrefix(rel, "info/") || rel == "info" {
			return "", false
		}
		if strings.HasPrefix(rel, "refs/") && ev.Has(fsnotify.Create) {
			if info, statErr := os.Stat(name); statErr == nil && info.IsDir() {
				_ = rw.fsw.Add(name)
			}
		}
		switch rel {
		case "HEAD", "index", "packed-refs", "FETCH_HEAD", "MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD":
			return KindGit, true
		}
		if strings.HasPrefix(rel, "refs/") {
			return KindGit, true
		}
		return "", false
	}

	// Working-tree path: check ignored ancestor directories.
	if rel, err := filepath.Rel(rw.repo, name); err == nil {
		for _, part := range strings.Split(filepath.ToSlash(rel), "/") {
			if _, ignored := ignoredDirs[part]; ignored {
				return "", false
			}
		}
	}

	if ev.Has(fsnotify.Create) && rw.worktreeDirs < rw.cfg.MaxWorktreeDirs {
		if info, err := os.Stat(name); err == nil && info.IsDir() {
			if _, ignored := ignoredDirs[base]; !ignored {
				if err := rw.fsw.Add(name); err == nil {
					rw.worktreeDirs++
				}
			}
		}
	}

	return KindWorktree, true
}

func (rw *repoWatcher) loop() {
	defer close(rw.doneCh)

	var (
		pendingKind   EventKind
		debounceTimer *time.Timer
		debounceCh    <-chan time.Time
		maxWaitTimer  *time.Timer
		maxWaitCh     <-chan time.Time
	)

	stopTimers := func() {
		if debounceTimer != nil {
			if !debounceTimer.Stop() {
				select {
				case <-debounceTimer.C:
				default:
				}
			}
			debounceTimer = nil
			debounceCh = nil
		}
		if maxWaitTimer != nil {
			if !maxWaitTimer.Stop() {
				select {
				case <-maxWaitTimer.C:
				default:
				}
			}
			maxWaitTimer = nil
			maxWaitCh = nil
		}
	}
	defer stopTimers()

	flush := func() {
		if pendingKind == "" {
			return
		}
		kind := pendingKind
		pendingKind = ""
		stopTimers()
		gen := rw.gen.Add(1)
		rw.broadcast(RepoEvent{
			Repo:       rw.repo,
			Generation: gen,
			Kind:       kind,
		})
	}

	for {
		select {
		case <-rw.stopCh:
			return

		case ev, ok := <-rw.fsw.Events:
			if !ok {
				return
			}
			kind, relevant := rw.classifyEvent(ev)
			if !relevant {
				continue
			}
			if pendingKind != KindGit {
				pendingKind = kind
			}
			if debounceTimer == nil {
				debounceTimer = time.NewTimer(rw.cfg.Debounce)
				debounceCh = debounceTimer.C
			} else {
				if !debounceTimer.Stop() {
					select {
					case <-debounceTimer.C:
					default:
					}
				}
				debounceTimer.Reset(rw.cfg.Debounce)
			}
			if maxWaitTimer == nil {
				maxWaitTimer = time.NewTimer(rw.cfg.MaxWait)
				maxWaitCh = maxWaitTimer.C
			}

		case err, ok := <-rw.fsw.Errors:
			if !ok {
				return
			}
			slog.Debug("repo watcher error", "repo", rw.repo, "err", err)

		case <-debounceCh:
			flush()

		case <-maxWaitCh:
			flush()
		}
	}
}
