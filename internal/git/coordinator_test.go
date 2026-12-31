package git

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestRepoCoordinatorSnapshotSingleFlight(t *testing.T) {
	coord := NewRepoCoordinator()
	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})

	fn := func(ctx context.Context) (RepoSnapshot, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		<-release
		return RepoSnapshot{Info: RepoInfo{Branch: "main", ChangedCount: 2}}, nil
	}

	const waiters = 5
	var wg sync.WaitGroup
	errs := make([]error, waiters)
	results := make([]RepoSnapshot, waiters)

	// Start 1 caller whose context will be cancelled while waiting, plus 4 normal waiters.
	cancelCtx, cancel := context.WithCancel(context.Background())
	wg.Add(1)
	go func() {
		defer wg.Done()
		results[0], errs[0] = coord.Snapshot(cancelCtx, "/tmp/repo-sf", fn)
	}()

	<-started

	for i := 1; i < waiters; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[idx], errs[idx] = coord.Snapshot(context.Background(), "/tmp/repo-sf", fn)
		}()
	}

	// Give goroutines a moment to join the in-flight call, then cancel waiter 0.
	time.Sleep(20 * time.Millisecond)
	cancel()
	close(release)
	wg.Wait()

	if got := calls.Load(); got != 1 {
		t.Fatalf("expected 1 single-flight execution, got %d", got)
	}
	if !errors.Is(errs[0], context.Canceled) {
		t.Fatalf("expected waiter 0 to receive context.Canceled, got %v", errs[0])
	}
	for i := 1; i < waiters; i++ {
		if errs[i] != nil {
			t.Fatalf("waiter %d unexpected error: %v", i, errs[i])
		}
		if results[i].Info.Branch != "main" || results[i].Info.ChangedCount != 2 {
			t.Fatalf("waiter %d unexpected snapshot: %+v", i, results[i])
		}
	}
}

func TestRepoCoordinatorWriteRetriesTransientLock(t *testing.T) {
	coord := NewRepoCoordinator()
	coord.lockRetryBackoffs = []time.Duration{5 * time.Millisecond, 5 * time.Millisecond, 5 * time.Millisecond}

	var attempts int
	err := coord.Write(context.Background(), "/tmp/repo-lock", func() error {
		attempts++
		if attempts < 3 {
			return errors.New("fatal: Unable to create '/tmp/repo-lock/.git/index.lock': File exists.")
		}
		return nil
	})
	if err != nil {
		t.Fatalf("expected retry to succeed on 3rd attempt, got %v", err)
	}
	if attempts != 3 {
		t.Fatalf("expected 3 attempts, got %d", attempts)
	}

	// Non-lock error must NOT be retried.
	nonLockAttempts := 0
	nonLockErr := errors.New("nothing to commit, working tree clean")
	err = coord.Write(context.Background(), "/tmp/repo-lock", func() error {
		nonLockAttempts++
		return nonLockErr
	})
	if !errors.Is(err, nonLockErr) || nonLockAttempts != 1 {
		t.Fatalf("expected immediate non-lock error without retry, got err=%v attempts=%d", err, nonLockAttempts)
	}
}

func TestRepoCoordinatorReadBoundsConcurrencyAndHonorsCancel(t *testing.T) {
	coord := NewRepoCoordinator()
	coord.maxConcurrentReads = 2

	entered := make(chan struct{}, 2)
	release := make(chan struct{})

	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = coord.Read(context.Background(), "/tmp/repo-sem", func(ctx context.Context) error {
				entered <- struct{}{}
				<-release
				return nil
			})
		}()
	}

	<-entered
	<-entered

	// Third concurrent read should block until its ctx is cancelled.
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
	defer cancel()
	err := coord.Read(ctx, "/tmp/repo-sem", func(ctx context.Context) error {
		t.Error("third read should not have entered while slots are full")
		return nil
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected context.DeadlineExceeded for blocked 3rd read, got %v", err)
	}

	close(release)
	wg.Wait()
}
