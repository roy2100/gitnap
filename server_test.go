package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"gitnap/internal/store"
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
