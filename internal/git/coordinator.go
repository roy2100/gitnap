package git

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const defaultMaxConcurrentReads = 3

var defaultLockRetryBackoffs = []time.Duration{
	50 * time.Millisecond,
	150 * time.Millisecond,
	300 * time.Millisecond,
}

type snapshotFlight struct {
	done chan struct{}
	res  RepoSnapshot
	err  error
}

type repoGate struct {
	writeMu    sync.Mutex
	readSem    chan struct{}
	snapMu     sync.Mutex
	snapFlight *snapshotFlight
}

// RepoCoordinator coordinates concurrent Git operations per repository:
//   - coalesces overlapping GetRepoSnapshot calls via single-flight,
//   - caps concurrent diff/show read subprocesses per repo while honoring ctx cancellation,
//   - serializes mutating Git operations and retries transient index.lock / ref-lock contention.
type RepoCoordinator struct {
	mu                 sync.Mutex
	repos              map[string]*repoGate
	maxConcurrentReads int
	lockRetryBackoffs  []time.Duration
}

// NewRepoCoordinator creates a RepoCoordinator with sensible concurrency and retry defaults.
func NewRepoCoordinator() *RepoCoordinator {
	return &RepoCoordinator{
		repos:              make(map[string]*repoGate),
		maxConcurrentReads: defaultMaxConcurrentReads,
		lockRetryBackoffs:  append([]time.Duration(nil), defaultLockRetryBackoffs...),
	}
}

func (c *RepoCoordinator) gateFor(path string) *repoGate {
	key := filepath.Clean(strings.TrimSpace(path))
	c.mu.Lock()
	defer c.mu.Unlock()
	g, ok := c.repos[key]
	if !ok {
		g = &repoGate{
			readSem: make(chan struct{}, c.maxConcurrentReads),
		}
		c.repos[key] = g
	}
	return g
}

// Snapshot coalesces concurrent snapshot requests for the same repository so only one
// `git status` subprocess runs at a time. Individual callers still honor ctx.Done()
// while waiting, without aborting the shared flight for other waiters.
func (c *RepoCoordinator) Snapshot(
	ctx context.Context,
	path string,
	fn func(context.Context) (RepoSnapshot, error),
) (RepoSnapshot, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return RepoSnapshot{}, err
	}

	gate := c.gateFor(path)
	gate.snapMu.Lock()
	flight := gate.snapFlight
	if flight == nil {
		flight = &snapshotFlight{done: make(chan struct{})}
		gate.snapFlight = flight
		gate.snapMu.Unlock()

		go func() {
			res, err := fn(context.Background())
			flight.res = res
			flight.err = err
			gate.snapMu.Lock()
			if gate.snapFlight == flight {
				gate.snapFlight = nil
			}
			gate.snapMu.Unlock()
			close(flight.done)
		}()
	} else {
		gate.snapMu.Unlock()
	}

	select {
	case <-flight.done:
		return flight.res, flight.err
	case <-ctx.Done():
		return RepoSnapshot{}, ctx.Err()
	}
}

// Read bounds concurrent read subprocesses (e.g. git diff / git show) per repository
// while honoring caller cancellation before and during execution.
func (c *RepoCoordinator) Read(ctx context.Context, path string, fn func(context.Context) error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	gate := c.gateFor(path)
	select {
	case gate.readSem <- struct{}{}:
		defer func() { <-gate.readSem }()
	case <-ctx.Done():
		return ctx.Err()
	}

	return fn(ctx)
}

// Write serializes mutating Git operations per repository and retries transient
// lock contention (such as an external agent briefly holding .git/index.lock).
func (c *RepoCoordinator) Write(ctx context.Context, path string, fn func() error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	gate := c.gateFor(path)
	gate.writeMu.Lock()
	defer gate.writeMu.Unlock()

	var err error
	for attempt := 0; ; attempt++ {
		err = fn()
		if err == nil || !isTransientGitLockError(err) || attempt >= len(c.lockRetryBackoffs) {
			return err
		}
		timer := time.NewTimer(c.lockRetryBackoffs[attempt])
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		}
	}
}

// isTransientGitLockError reports whether err looks like short-lived Git lock contention
// caused by a concurrent external git process (e.g. an agent running commit/add/push).
func isTransientGitLockError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "index.lock") ||
		strings.Contains(msg, "another git process seems to be running") ||
		strings.Contains(msg, "cannot lock ref") ||
		(strings.Contains(msg, ".lock") && strings.Contains(msg, "file exists"))
}
