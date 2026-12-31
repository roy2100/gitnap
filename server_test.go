package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gitnap/internal/store"
	"gitnap/internal/watcher"
)

func newTestAPIServer(t *testing.T, token string) (*apiServer, http.Handler) {
	t.Helper()
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	repoStore := store.NewStore(cfgPath)
	svc := NewGitService(repoStore)
	srv := newAPIServer(svc, repoStore, token)
	return srv, srv.Handler()
}

func TestAPIServerAuthAndHealthz(t *testing.T) {
	_, h := newTestAPIServer(t, "secret-token")

	// Missing token -> 401
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// Valid token + CORS origin -> 200
	req = httptest.NewRequest(http.MethodGet, "/healthz", nil)
	req.Header.Set("X-MacWebShell-Token", "secret-token")
	req.Header.Set("Origin", "app://localhost")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid token, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "app://localhost" {
		t.Fatalf("expected CORS header app://localhost, got %q", got)
	}
}

func TestAPIServerShellWindowSizeAndState(t *testing.T) {
	_, h := newTestAPIServer(t, "")

	body := bytes.NewBufferString(`{"width":1380,"height":860}`)
	req := httptest.NewRequest(http.MethodPost, "/api/shell/window-size", body)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 saving window size, got %d: %s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/shell/state", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 reading shell state, got %d", rec.Code)
	}
	var st shellStateResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("unmarshal state: %v", err)
	}
	if st.WindowWidth != 1380 || st.WindowHeight != 860 {
		t.Fatalf("expected 1380x860, got %dx%d", st.WindowWidth, st.WindowHeight)
	}
}

func TestAPIServerRPCListRepos(t *testing.T) {
	_, h := newTestAPIServer(t, "")

	req := httptest.NewRequest(http.MethodPost, "/api/rpc/ListRepos", bytes.NewBufferString(`{}`))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from ListRepos, got %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Result store.Config `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Result.Repos) != 0 {
		t.Fatalf("expected 0 repos, got %d", len(payload.Result.Repos))
	}
}

func TestAPIServerEventsStreamsRepoChange(t *testing.T) {
	repo := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repo, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}

	apiSrv, h := newTestAPIServer(t, "stream-token")
	apiSrv.watcherMgr = watcher.NewManager(watcher.Config{
		Debounce: 40 * time.Millisecond,
		MaxWait:  200 * time.Millisecond,
	})
	defer apiSrv.Close()

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		ts.URL+"/api/events?repo="+url.QueryEscape(repo),
		nil,
	)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-MacWebShell-Token", "stream-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("SSE connect failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for SSE stream, got %d", resp.StatusCode)
	}

	scanner := bufio.NewScanner(resp.Body)
	// Read initial ": connected" comment.
	if !scanner.Scan() || !strings.HasPrefix(scanner.Text(), ": connected") {
		t.Fatalf("expected initial connected comment, got %q (err=%v)", scanner.Text(), scanner.Err())
	}

	// Mutate a file in the watched repo.
	if err := os.WriteFile(filepath.Join(repo, "hello.txt"), []byte("world\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	var gotEvent watcher.RepoEvent
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "data:") {
			raw := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if err := json.Unmarshal([]byte(raw), &gotEvent); err != nil {
				t.Fatalf("unmarshal SSE payload %q: %v", raw, err)
			}
			break
		}
	}

	if gotEvent.Repo != filepath.Clean(repo) || gotEvent.Kind != watcher.KindWorktree || gotEvent.Generation < 1 {
		t.Fatalf("unexpected SSE repo event: %+v", gotEvent)
	}
}
