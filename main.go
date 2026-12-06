package main

import (
	"context"
	"embed"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	applog "gitnap/internal/logger"
	"gitnap/internal/store"
)

const (
	defaultWindowWidth  = 1200
	defaultWindowHeight = 780
	minWindowWidth      = 840
	minWindowHeight     = 540
	windowResizeDelay   = 300 * time.Millisecond
	memoryLogInterval   = time.Minute
)

//go:embed all:frontend/dist
var assets embed.FS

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

func main() {
	appStart := time.Now()
	logDir := applog.DefaultLogDir()
	appLogger := applog.New(applog.Config{
		Dir:        logDir,
		Level:      envLogLevel(),
		AlsoStdout: envLogStdout(),
	})
	slog.SetDefault(appLogger)

	slog.Info("app starting",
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
		slog.Warn("load config for window size failed", "err", err)
		cfg = store.Config{}
	}
	initialWidth, initialHeight := resolveInitialWindowSize(cfg)
	sizeTracker := newWindowSizeTracker(cfg.WindowWidth, cfg.WindowHeight, windowResizeDelay, func(w, h int) error {
		_, err := repoStore.SetWindowSize(w, h)
		return err
	})

	lifecycle := &windowLifecycle{}
	gitService := NewGitService(repoStore)
	gitService.setAppStart(appStart)
	gitService.prewarmStartup(cfg)

	stopMemMonitor := applog.StartMemoryMonitor(context.Background(), appLogger, memoryLogInterval)
	var shutdownOnce sync.Once
	onShutdown := func(reason string) {
		shutdownOnce.Do(func() {
			stopMemMonitor()
			sizeTracker.Flush()
			args := append([]any{"reason", reason, "uptime_ms", time.Since(appStart).Milliseconds()}, applog.MemoryAttrs()...)
			slog.Info("app shutting down", args...)
		})
	}

	app := application.New(application.Options{
		Name:        "GitNap",
		Description: "Minimal read-only local Git GUI",
		Services: []application.Service{
			application.NewService(gitService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		ShouldQuit: func() bool {
			lifecycle.beginQuit()
			return true
		},
		OnShutdown: func() {
			onShutdown("wails_shutdown")
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})

	appMenu, syncRepoMenuEnabled := buildApplicationMenu(app, repoStore)
	syncRepoMenuEnabled(cfg.ActiveRepo != "")
	gitService.setOnActiveRepoChange(func(activeRepo string) {
		syncRepoMenuEnabled(activeRepo != "")
	})
	app.Menu.Set(appMenu)

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "GitNap",
		Width:     initialWidth,
		Height:    initialHeight,
		MinWidth:  minWindowWidth,
		MinHeight: minWindowHeight,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 0,
			TitleBar:                application.MacTitleBarHiddenInset,
		},
		BackgroundColour: application.NewRGB(255, 255, 255),
		URL:              "/",
	})

	app.Event.OnApplicationEvent(events.Mac.ApplicationWillTerminate, func(_ *application.ApplicationEvent) {
		lifecycle.beginQuit()
		onShutdown("mac_will_terminate")
	})

	app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(_ *application.ApplicationEvent) {
		if win.IsMinimised() {
			win.Restore()
		}
		win.Show()
		win.Focus()
	})

	win.OnWindowEvent(events.Common.WindowDidResize, func(_ *application.WindowEvent) {
		if win.IsFullscreen() || win.IsMinimised() {
			return
		}
		w, h := win.Size()
		if w > 0 && h > 0 {
			sizeTracker.Record(w, h)
		}
	})

	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		sizeTracker.Flush()
		if lifecycle.shouldHideOnClose() {
			win.Hide()
			e.Cancel()
		}
	})

	initArgs := append([]any{
		"duration_ms", time.Since(appStart).Milliseconds(),
		"repos_count", len(cfg.Repos),
		"active_repo", cfg.ActiveRepo,
	}, applog.MemoryAttrs()...)
	slog.Info("app initialized", initArgs...)

	if err := app.Run(); err != nil {
		fatal(appLogger, "app run failed", "err", err)
	}
}
