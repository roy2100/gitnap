package main

import (
	"sync"
	"testing"
	"time"

	"gitnap/internal/store"
)

func TestResolveInitialWindowSize(t *testing.T) {
	tests := []struct {
		name       string
		cfg        store.Config
		wantWidth  int
		wantHeight int
	}{
		{
			name:       "empty config falls back to default",
			cfg:        store.Config{},
			wantWidth:  defaultWindowWidth,
			wantHeight: defaultWindowHeight,
		},
		{
			name:       "partial zero height falls back to default",
			cfg:        store.Config{WindowWidth: 1400, WindowHeight: 0},
			wantWidth:  defaultWindowWidth,
			wantHeight: defaultWindowHeight,
		},
		{
			name:       "negative dimensions fall back to default",
			cfg:        store.Config{WindowWidth: -100, WindowHeight: 900},
			wantWidth:  defaultWindowWidth,
			wantHeight: defaultWindowHeight,
		},
		{
			name:       "valid dimensions above min restore exactly",
			cfg:        store.Config{WindowWidth: 1440, WindowHeight: 920},
			wantWidth:  1440,
			wantHeight: 920,
		},
		{
			name:       "dimensions below min clamp to minimum",
			cfg:        store.Config{WindowWidth: 500, WindowHeight: 400},
			wantWidth:  minWindowWidth,
			wantHeight: minWindowHeight,
		},
		{
			name:       "one axis below min clamps only that axis",
			cfg:        store.Config{WindowWidth: 600, WindowHeight: 820},
			wantWidth:  minWindowWidth,
			wantHeight: 820,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gotW, gotH := resolveInitialWindowSize(tc.cfg)
			if gotW != tc.wantWidth || gotH != tc.wantHeight {
				t.Fatalf("resolveInitialWindowSize(%+v) = %dx%d, want %dx%d",
					tc.cfg, gotW, gotH, tc.wantWidth, tc.wantHeight)
			}
		})
	}
}

func TestWindowSizeTracker(t *testing.T) {
	t.Run("coalesces rapid records into single debounced save", func(t *testing.T) {
		var mu sync.Mutex
		var saves [][2]int
		savedCh := make(chan [2]int, 4)

		tracker := newWindowSizeTracker(1200, 780, 40*time.Millisecond, func(w, h int) error {
			mu.Lock()
			saves = append(saves, [2]int{w, h})
			mu.Unlock()
			savedCh <- [2]int{w, h}
			return nil
		})

		tracker.Record(1250, 800)
		tracker.Record(1300, 840)
		tracker.Record(1360, 880)

		select {
		case got := <-savedCh:
			if got != ([2]int{1360, 880}) {
				t.Fatalf("expected final coalesced size 1360x880, got %v", got)
			}
		case <-time.After(500 * time.Millisecond):
			t.Fatal("timed out waiting for debounced save")
		}

		time.Sleep(80 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		if len(saves) != 1 {
			t.Fatalf("expected 1 coalesced save, got %d (%v)", len(saves), saves)
		}
	})

	t.Run("flush saves immediately and cancels pending timer", func(t *testing.T) {
		var mu sync.Mutex
		var saves [][2]int

		tracker := newWindowSizeTracker(1200, 780, 200*time.Millisecond, func(w, h int) error {
			mu.Lock()
			saves = append(saves, [2]int{w, h})
			mu.Unlock()
			return nil
		})

		tracker.Record(1500, 950)
		tracker.Flush()

		mu.Lock()
		if len(saves) != 1 || saves[0] != ([2]int{1500, 950}) {
			mu.Unlock()
			t.Fatalf("expected immediate flush of 1500x950, got %v", saves)
		}
		mu.Unlock()

		// Wait past debounce delay to confirm timer does not fire again.
		time.Sleep(250 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		if len(saves) != 1 {
			t.Fatalf("expected timer to be cancelled after Flush, got %d saves (%v)", len(saves), saves)
		}
	})

	t.Run("ignores already-saved and invalid sizes", func(t *testing.T) {
		var mu sync.Mutex
		var saves [][2]int

		tracker := newWindowSizeTracker(1200, 780, 30*time.Millisecond, func(w, h int) error {
			mu.Lock()
			saves = append(saves, [2]int{w, h})
			mu.Unlock()
			return nil
		})

		tracker.Record(0, 780)
		tracker.Record(1200, 0)
		tracker.Record(-10, 500)
		tracker.Record(1200, 780)
		tracker.Flush()

		time.Sleep(60 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		if len(saves) != 0 {
			t.Fatalf("expected 0 saves for invalid/unchanged sizes, got %v", saves)
		}
	})
}

func TestWindowLifecycleHideVsQuit(t *testing.T) {
	lifecycle := &windowLifecycle{}
	if !lifecycle.shouldHideOnClose() {
		t.Fatal("expected closing window before quit to hide instead of terminating")
	}

	lifecycle.beginQuit()
	if lifecycle.shouldHideOnClose() {
		t.Fatal("expected closing window after beginQuit to allow termination")
	}
}
