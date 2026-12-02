package main

import (
	"embed"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"mygit/internal/store"
)

const (
	defaultWindowWidth  = 1200
	defaultWindowHeight = 780
	minWindowWidth      = 840
	minWindowHeight     = 540
	windowResizeDelay   = 300 * time.Millisecond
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
		log.Printf("save window size: %v", err)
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

func main() {
	repoStore, err := store.NewDefaultStore()
	if err != nil {
		log.Fatal(err)
	}

	cfg, err := repoStore.Load()
	if err != nil {
		log.Printf("load config for window size: %v", err)
		cfg = store.Config{}
	}
	initialWidth, initialHeight := resolveInitialWindowSize(cfg)
	sizeTracker := newWindowSizeTracker(cfg.WindowWidth, cfg.WindowHeight, windowResizeDelay, func(w, h int) error {
		_, err := repoStore.SetWindowSize(w, h)
		return err
	})

	lifecycle := &windowLifecycle{}
	gitService := NewGitService(repoStore)
	gitService.prewarmStartup(cfg)

	app := application.New(application.Options{
		Name:        "Mygit",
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
			sizeTracker.Flush()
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
		Title:     "Mygit",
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
		sizeTracker.Flush()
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

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
