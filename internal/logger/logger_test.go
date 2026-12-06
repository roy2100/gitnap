package logger_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"gitnap/internal/logger"
)

func TestNDJSONShape(t *testing.T) {
	var buf bytes.Buffer
	log := logger.New(logger.Config{Writer: &buf, Level: slog.LevelInfo})

	inner := errors.New("exit status 128")
	wrapped := fmt.Errorf("git status failed: %w", inner)
	log.Info("git service call", "op", "GetRepoSnapshot", "duration_ms", 42, "err", wrapped)

	line := strings.TrimSpace(buf.String())
	var rec map[string]any
	if err := json.Unmarshal([]byte(line), &rec); err != nil {
		t.Fatalf("not valid JSON: %v (%q)", err, line)
	}

	for _, k := range []string{"ts", "t", "level", "lvl", "msg", "pid", "host", "ctx"} {
		if _, ok := rec[k]; !ok {
			t.Errorf("missing field %q in %v", k, rec)
		}
	}
	if rec["level"] != "info" {
		t.Errorf("level: got %v, want info", rec["level"])
	}
	if rec["lvl"].(float64) != 30 {
		t.Errorf("lvl: got %v, want 30", rec["lvl"])
	}
	if rec["msg"] != "git service call" {
		t.Errorf("msg: got %v", rec["msg"])
	}
	ctx := rec["ctx"].(map[string]any)
	if ctx["app"] != "gitnap" {
		t.Errorf("ctx.app: got %v", ctx["app"])
	}
	if ctx["op"] != "GetRepoSnapshot" {
		t.Errorf("ctx.op: got %v", ctx["op"])
	}
	if ctx["duration_ms"].(float64) != 42 {
		t.Errorf("ctx.duration_ms: got %v", ctx["duration_ms"])
	}
	if _, hasErrInCtx := ctx["err"]; hasErrInCtx {
		t.Error("err should be lifted to top-level, not left in ctx")
	}
	errObj, ok := rec["err"].(map[string]any)
	if !ok || errObj["message"] != wrapped.Error() || errObj["cause"] != inner.Error() {
		t.Errorf("err object: got %v", rec["err"])
	}
	if ts, _ := rec["ts"].(string); !strings.HasSuffix(ts, "Z") || !strings.Contains(ts, ".") {
		t.Errorf("ts not ISO-8601-ms-Z: %q", ts)
	}
}

func TestLevelFilteringAndFatal(t *testing.T) {
	var buf bytes.Buffer
	log := logger.New(logger.Config{Writer: &buf, Level: slog.LevelWarn})
	log.Info("suppressed")
	log.Warn("shown")
	logger.Fatal(log, "fatal event", "code", 1)

	out := buf.String()
	if strings.Contains(out, "suppressed") {
		t.Error("info logged below the warn threshold")
	}
	if !strings.Contains(out, "shown") {
		t.Error("warn not logged")
	}

	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d: %s", len(lines), out)
	}
	var fatalRec map[string]any
	if err := json.Unmarshal([]byte(lines[1]), &fatalRec); err != nil {
		t.Fatalf("invalid fatal JSON: %v", err)
	}
	if fatalRec["level"] != "fatal" || fatalRec["lvl"].(float64) != 60 {
		t.Errorf("fatal level mismatch: %v", fatalRec)
	}
}

func TestRotationFiresAtSizeCap(t *testing.T) {
	dir := t.TempDir()
	log := logger.New(logger.Config{Dir: dir, Filename: "app", MaxSizeMB: 1, Level: slog.LevelInfo})
	big := strings.Repeat("x", 512)
	for i := 0; i < 4000; i++ {
		log.Info("filler", "i", i, "pad", big)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var appFiles int
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "app") {
			appFiles++
		}
	}
	if appFiles < 2 {
		names := make([]string, len(entries))
		for i, e := range entries {
			names[i] = e.Name()
		}
		t.Errorf("expected a rotated file (>=2 app* files), got %d: %v", appFiles, names)
	}
}

func TestMemorySnapshotLogging(t *testing.T) {
	var buf bytes.Buffer
	log := logger.New(logger.Config{Writer: &buf, Level: slog.LevelInfo})
	log.Info("startup memory", logger.MemoryAttrs()...)

	var rec map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &rec); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	ctx := rec["ctx"].(map[string]any)
	for _, key := range []string{"heap_alloc_mb", "heap_inuse_mb", "sys_mb", "num_gc", "goroutines"} {
		if _, ok := ctx[key]; !ok {
			t.Errorf("missing memory attr %q in %v", key, ctx)
		}
	}
}

func TestStartMemoryMonitor(t *testing.T) {
	var buf bytes.Buffer
	log := logger.New(logger.Config{Writer: &buf, Level: slog.LevelInfo})
	stop := logger.StartMemoryMonitor(context.Background(), log, 10*time.Millisecond)
	time.Sleep(45 * time.Millisecond)
	stop()

	out := strings.TrimSpace(buf.String())
	if out == "" {
		t.Fatal("expected at least one memory snapshot log")
	}
	if !strings.Contains(out, `"msg":"memory snapshot"`) {
		t.Errorf("unexpected monitor output: %s", out)
	}
}

func TestDefaultLogDirEnvOverride(t *testing.T) {
	t.Setenv("GITNAP_LOG_DIR", "/tmp/custom-gitnap-logs")
	if got := logger.DefaultLogDir(); got != "/tmp/custom-gitnap-logs" {
		t.Errorf("got %q, want /tmp/custom-gitnap-logs", got)
	}
}
