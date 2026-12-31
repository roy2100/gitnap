package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	applog "gitnap/internal/logger"
	"gitnap/internal/store"
)

const (
	defaultWindowWidth  = 1200
	defaultWindowHeight = 780
	minWindowWidth      = 840
	minWindowHeight     = 540
	defaultListenAddr   = "127.0.0.1:17920"
	memoryLogInterval   = time.Minute
)

func resolveInitialWindowSize(cfg store.Config) (int, int) {
	if cfg.WindowWidth <= 0 || cfg.WindowHeight <= 0 {
		return defaultWindowWidth, defaultWindowHeight
	}
	return max(cfg.WindowWidth, minWindowWidth), max(cfg.WindowHeight, minWindowHeight)
}

type windowSizeTracker struct {
	mu            sync.Mutex
	delay         time.Duration
	saveFn        func(width, height int) error
	timer         *time.Timer
	pendingWidth  int
	pendingHeight int
	savedWidth    int
	savedHeight   int
}

func newWindowSizeTracker(initialWidth, initialHeight int, delay time.Duration, saveFn func(int, int) error) *windowSizeTracker {
	return &windowSizeTracker{
		delay:       delay,
		saveFn:      saveFn,
		savedWidth:  initialWidth,
		savedHeight: initialHeight,
	}
}

func (t *windowSizeTracker) Record(width, height int) {
	if width <= 0 || height <= 0 {
		return
	}

	t.mu.Lock()
	defer t.mu.Unlock()

	t.pendingWidth = width
	t.pendingHeight = height

	if width == t.savedWidth && height == t.savedHeight {
		if t.timer != nil {
			t.timer.Stop()
			t.timer = nil
		}
		return
	}

	if t.timer != nil {
		t.timer.Stop()
	}
	t.timer = time.AfterFunc(t.delay, t.Flush)
}

func (t *windowSizeTracker) Flush() {
	t.mu.Lock()
	if t.timer != nil {
		t.timer.Stop()
		t.timer = nil
	}
	if t.pendingWidth <= 0 || t.pendingHeight <= 0 || (t.pendingWidth == t.savedWidth && t.pendingHeight == t.savedHeight) {
		t.mu.Unlock()
		return
	}
	w, h := t.pendingWidth, t.pendingHeight
	t.mu.Unlock()

	if err := t.saveFn(w, h); err != nil {
		slog.Error("save window size failed", "width", w, "height", h, "err", err)
		return
	}

	t.mu.Lock()
	t.savedWidth = w
	t.savedHeight = h
	t.mu.Unlock()
}

type windowLifecycle struct {
	quitting atomic.Bool
}

func (l *windowLifecycle) beginQuit() {
	l.quitting.Store(true)
}

func (l *windowLifecycle) shouldHideOnClose() bool {
	return !l.quitting.Load()
}

func fatal(l *slog.Logger, msg string, args ...any) {
	applog.Fatal(l, msg, args...)
	os.Exit(1)
}

func envLogLevel() slog.Level {
	for _, key := range []string{"GITNAP_LOG_LEVEL", "LOG_LEVEL"} {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return applog.ParseLevel(v)
		}
	}
	return slog.LevelInfo
}

func envLogStdout() bool {
	for _, key := range []string{"GITNAP_LOG_STDOUT", "LOG_STDOUT"} {
		v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
		if v == "1" || v == "true" || v == "yes" {
			return true
		}
	}
	return false
}

func listenAddr() string {
	if v := strings.TrimSpace(os.Getenv("MACWEBSHELL_ADDR")); v != "" {
		return v
	}
	if v := strings.TrimSpace(os.Getenv("GITNAP_ADDR")); v != "" {
		return v
	}
	return defaultListenAddr
}

func main() {
	appStart := time.Now()
	logDir := applog.DefaultLogDir()
	appLogger := applog.New(applog.Config{
		Dir:        logDir,
		Level:      envLogLevel(),
		AlsoStdout: envLogStdout(),
	})
	slog.SetDefault(appLogger)

	slog.Info("gitnap-core starting",
		"log_dir", logDir,
		"os", runtime.GOOS,
		"arch", runtime.GOARCH,
		"go_version", runtime.Version(),
	)

	repoStore, err := store.NewDefaultStore()
	if err != nil {
		fatal(appLogger, "failed to initialize store", "err", err)
	}

	cfg, err := repoStore.Load()
	if err != nil {
		slog.Warn("load config failed", "err", err)
		cfg = store.Config{}
	}

	gitService := NewGitService(repoStore)
	gitService.setAppStart(appStart)
	gitService.prewarmStartup(cfg)

	stopMemMonitor := applog.StartMemoryMonitor(context.Background(), appLogger, memoryLogInterval)
	defer stopMemMonitor()

	addr := listenAddr()
	token := strings.TrimSpace(os.Getenv("MACWEBSHELL_TOKEN"))
	shutdownCh := make(chan struct{})
	apiSrv := newAPIServer(gitService, repoStore, token)
	apiSrv.setShutdownSignal(shutdownCh)
	defer apiSrv.Close()

	srv := &http.Server{
		Addr:              addr,
		Handler:           apiSrv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		sig := <-sigCh
		slog.Info("gitnap-core shutting down", "signal", sig.String(), "uptime_ms", time.Since(appStart).Milliseconds())
		close(shutdownCh)
		apiSrv.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()

	initArgs := append([]any{
		"addr", addr,
		"duration_ms", time.Since(appStart).Milliseconds(),
		"repos_count", len(cfg.Repos),
		"active_repo", cfg.ActiveRepo,
	}, applog.MemoryAttrs()...)
	slog.Info("gitnap-core listening", initArgs...)

	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal(appLogger, "http server failed", "err", err)
	}
}
