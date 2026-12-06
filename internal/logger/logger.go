// Package logger provides a shared structured slog.Logger writing NDJSON to
// <DefaultLogDir>/app.log with size rotation, gzip, and retention (via lumberjack.v2).
// Output matches the NDJSON record shape:
//
//	{ ts, t, level, lvl, msg, pid, host, ctx, err? }
//
// where ts is ISO-8601 with ms, t is epoch-ms, level is the name and lvl its
// numeric severity (debug 20 / info 30 / warn 40 / error 50 / fatal 60), and ctx
// holds the base fields (app) merged with per-call structured fields. An attr
// named "err" carrying an error is lifted into the top-level err object.
package logger

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	lumberjack "gopkg.in/natefinch/lumberjack.v2"
)

// Config controls the logger. Zero values fall back to defaults.
type Config struct {
	Dir        string     // log directory (default DefaultLogDir())
	Filename   string     // base name without extension (default "app")
	Level      slog.Level // minimum level (default Info)
	MaxSizeMB  int        // rotate when the active file exceeds this (default 10)
	MaxBackups int        // rotated files to keep (default 5)
	MaxAgeDays int        // delete rotated files older than this (default 14)
	App        string     // base ctx.app value (default "gitnap")
	AlsoStdout bool       // tee rotated file output to os.Stdout (useful in dev)
	Writer     io.Writer  // override sink (tests); when set, rotation config is ignored
}

// DefaultLogDir resolves the local log directory.
// It honors GITNAP_LOG_DIR / LOG_DIR when set, and otherwise uses
// ~/Library/Logs/gitnap on macOS or <UserConfigDir>/gitnap/logs elsewhere.
func DefaultLogDir() string {
	for _, key := range []string{"GITNAP_LOG_DIR", "LOG_DIR"} {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
	}
	if runtime.GOOS == "darwin" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return filepath.Join(home, "Library", "Logs", "gitnap")
		}
	}
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		return filepath.Join(cfgDir, "gitnap", "logs")
	}
	return "logs"
}

// ParseLevel maps a string level name to slog.Level, defaulting to slog.LevelInfo.
func ParseLevel(s string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// New builds the shared logger. Unless Writer is set, output goes to a
// lumberjack-rotated <Dir>/<Filename>.log.
func New(cfg Config) *slog.Logger {
	if cfg.Filename == "" {
		cfg.Filename = "app"
	}
	if cfg.Dir == "" {
		cfg.Dir = DefaultLogDir()
	}
	if cfg.MaxSizeMB == 0 {
		cfg.MaxSizeMB = 10
	}
	if cfg.MaxBackups == 0 {
		cfg.MaxBackups = 5
	}
	if cfg.MaxAgeDays == 0 {
		cfg.MaxAgeDays = 14
	}
	if cfg.App == "" {
		cfg.App = "gitnap"
	}

	w := cfg.Writer
	if w == nil {
		_ = os.MkdirAll(cfg.Dir, 0o755)
		lj := &lumberjack.Logger{
			Filename:   filepath.Join(cfg.Dir, cfg.Filename+".log"),
			MaxSize:    cfg.MaxSizeMB,
			MaxBackups: cfg.MaxBackups,
			MaxAge:     cfg.MaxAgeDays,
			Compress:   true,
		}
		if cfg.AlsoStdout {
			w = io.MultiWriter(os.Stdout, lj)
		} else {
			w = lj
		}
	}
	host, _ := os.Hostname()
	h := &handler{
		w:     w,
		level: cfg.Level,
		pid:   os.Getpid(),
		host:  host,
		app:   cfg.App,
		mu:    &sync.Mutex{},
	}
	return slog.New(h)
}

// LevelFatal sits above slog.LevelError and maps to "fatal"/60.
const LevelFatal = slog.LevelError + 4

// Fatal logs msg at fatal level through l without exiting.
func Fatal(l *slog.Logger, msg string, args ...any) {
	if l == nil {
		l = slog.Default()
	}
	l.Log(context.Background(), LevelFatal, msg, args...)
}

// MemoryAttrs returns current Go runtime memory and goroutine attributes.
func MemoryAttrs() []any {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return []any{
		"heap_alloc_mb", bytesToMB(ms.HeapAlloc),
		"heap_inuse_mb", bytesToMB(ms.HeapInuse),
		"sys_mb", bytesToMB(ms.Sys),
		"num_gc", ms.NumGC,
		"goroutines", runtime.NumGoroutine(),
	}
}

func bytesToMB(b uint64) float64 {
	return math.Round(float64(b)/(1024*1024)*100) / 100
}

// StartMemoryMonitor logs periodic memory snapshots at Info level until the
// returned stop function is called or ctx is cancelled.
func StartMemoryMonitor(ctx context.Context, l *slog.Logger, interval time.Duration) func() {
	if l == nil {
		l = slog.Default()
	}
	if interval <= 0 {
		interval = time.Minute
	}
	if ctx == nil {
		ctx = context.Background()
	}
	runCtx, cancel := context.WithCancel(ctx)
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				l.Info("memory snapshot", MemoryAttrs()...)
			}
		}
	}()
	return cancel
}

func levelName(l slog.Level) (string, int) {
	switch {
	case l <= slog.LevelDebug:
		return "debug", 20
	case l < slog.LevelWarn:
		return "info", 30
	case l < slog.LevelError:
		return "warn", 40
	case l < LevelFatal:
		return "error", 50
	default:
		return "fatal", 60
	}
}

type handler struct {
	w     io.Writer
	level slog.Level
	pid   int
	host  string
	app   string
	attrs []slog.Attr
	group string
	mu    *sync.Mutex
}

func (h *handler) Enabled(_ context.Context, l slog.Level) bool { return l >= h.level }

func (h *handler) WithAttrs(as []slog.Attr) slog.Handler {
	nh := *h
	nh.attrs = append(append([]slog.Attr{}, h.attrs...), as...)
	return &nh
}

func (h *handler) WithGroup(name string) slog.Handler {
	nh := *h
	if h.group != "" && name != "" {
		nh.group = h.group + "." + name
	} else if name != "" {
		nh.group = name
	}
	return &nh
}

func (h *handler) Handle(_ context.Context, r slog.Record) error {
	name, num := levelName(r.Level)
	ts := r.Time
	if ts.IsZero() {
		ts = time.Now()
	}

	ctx := map[string]any{"app": h.app}
	var errObj map[string]any

	add := func(a slog.Attr) {
		a.Value = a.Value.Resolve()
		if a.Equal(slog.Attr{}) {
			return
		}
		if a.Key == "err" {
			if e, ok := a.Value.Any().(error); ok {
				errObj = serializeError(e)
				return
			}
		}
		key := a.Key
		if h.group != "" {
			key = h.group + "." + key
		}
		ctx[key] = a.Value.Any()
	}
	for _, a := range h.attrs {
		add(a)
	}
	r.Attrs(func(a slog.Attr) bool {
		add(a)
		return true
	})

	rec := map[string]any{
		"ts":    ts.UTC().Format("2006-01-02T15:04:05.000Z07:00"),
		"t":     ts.UnixMilli(),
		"level": name,
		"lvl":   num,
		"msg":   r.Message,
		"pid":   h.pid,
		"host":  h.host,
		"ctx":   ctx,
	}
	if errObj != nil {
		rec["err"] = errObj
	}

	line, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	h.mu.Lock()
	defer h.mu.Unlock()
	_, err = h.w.Write(line)
	return err
}

func serializeError(e error) map[string]any {
	out := map[string]any{"name": "error", "message": e.Error()}
	if u := unwrap(e); u != nil {
		out["cause"] = u.Error()
	}
	return out
}

func unwrap(e error) error {
	type unwrapper interface{ Unwrap() error }
	if u, ok := e.(unwrapper); ok {
		return u.Unwrap()
	}
	return nil
}
