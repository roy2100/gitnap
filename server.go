package main

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"gitnap/internal/git"
	"gitnap/internal/store"
	"gitnap/internal/watcher"
)

type apiServer struct {
	svc        *GitService
	store      *store.Store
	token      string
	watcherMgr *watcher.Manager
	shutdownCh <-chan struct{}
}

func newAPIServer(svc *GitService, repoStore *store.Store, token string) *apiServer {
	return &apiServer{
		svc:        svc,
		store:      repoStore,
		token:      strings.TrimSpace(token),
		watcherMgr: watcher.NewManager(watcher.Config{}),
	}
}

func (a *apiServer) setShutdownSignal(ch <-chan struct{}) {
	a.shutdownCh = ch
}

func (a *apiServer) Close() {
	if a.watcherMgr != nil {
		a.watcherMgr.Close()
	}
}

func (a *apiServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", a.handleHealthz)
	mux.HandleFunc("/api/events", a.handleEvents)
	mux.HandleFunc("/api/shell/state", a.handleShellState)
	mux.HandleFunc("/api/shell/window-size", a.handleShellWindowSize)
	mux.HandleFunc("/api/shell/open-external", a.handleShellOpenExternal)
	mux.HandleFunc("/api/rpc/", a.handleRPC)
	return a.withCORSAndAuth(mux)
}

func isAllowedOrigin(origin string) bool {
	if origin == "" {
		return true
	}
	if origin == "app://localhost" {
		return true
	}
	return strings.HasPrefix(origin, "http://127.0.0.1:") ||
		strings.HasPrefix(origin, "http://localhost:") ||
		origin == "http://127.0.0.1" ||
		origin == "http://localhost"
}

func (a *apiServer) withCORSAndAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && isAllowedOrigin(origin) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-MacWebShell-Token")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		if a.token != "" {
			got := r.Header.Get("X-MacWebShell-Token")
			if subtle.ConstantTimeCompare([]byte(got), []byte(a.token)) != 1 {
				writeJSONError(w, http.StatusUnauthorized, "unauthorized")
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}

func (a *apiServer) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *apiServer) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	repoPath := strings.TrimSpace(r.URL.Query().Get("repo"))
	if repoPath == "" {
		writeJSONError(w, http.StatusBadRequest, "repo query parameter is required")
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSONError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	events, unsubscribe, err := a.watcherMgr.Subscribe(repoPath)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	defer unsubscribe()

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	// Send an initial ready comment so the client knows the stream is established.
	_, _ = io.WriteString(w, ": connected\n\n")
	flusher.Flush()

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-a.shutdownCh:
			return
		case <-heartbeat.C:
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case ev, open := <-events:
			if !open {
				return
			}
			data, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			if _, err := fmt.Fprintf(w, "event: repo_changed\ndata: %s\n\n", data); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

type shellStateResponse struct {
	WindowWidth  int    `json:"windowWidth"`
	WindowHeight int    `json:"windowHeight"`
	ActiveRepo   string `json:"activeRepo"`
}

func (a *apiServer) handleShellState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	cfg, err := a.store.Load()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	width, height := resolveInitialWindowSize(cfg)
	writeJSON(w, http.StatusOK, shellStateResponse{
		WindowWidth:  width,
		WindowHeight: height,
		ActiveRepo:   cfg.ActiveRepo,
	})
}

func (a *apiServer) handleShellWindowSize(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Width  int `json:"width"`
		Height int `json:"height"`
	}
	if err := decodeJSONBody(r, &req); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Width <= 0 || req.Height <= 0 {
		writeJSONError(w, http.StatusBadRequest, "width and height must be positive")
		return
	}
	if _, err := a.store.SetWindowSize(req.Width, req.Height); err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *apiServer) handleShellOpenExternal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Action string `json:"action"`
	}
	if err := decodeJSONBody(r, &req); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	cfg, err := a.store.Load()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var openErr error
	switch req.Action {
	case "terminal":
		openErr = openInTerminal(cfg.ActiveRepo)
	case "finder":
		openErr = showInFinder(cfg.ActiveRepo)
	case "vscode":
		openErr = openInVSCode(cfg.ActiveRepo)
	case "remote":
		openErr = openInRemote(cfg.ActiveRepo)
	default:
		writeJSONError(w, http.StatusBadRequest, fmt.Sprintf("unknown action: %s", req.Action))
		return
	}
	if openErr != nil {
		writeJSONError(w, http.StatusBadRequest, openErr.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *apiServer) handleRPC(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	method := strings.TrimPrefix(r.URL.Path, "/api/rpc/")
	var (
		res any
		err error
	)

	switch method {
	case "GetStartupSnapshot":
		res, err = a.svc.GetStartupSnapshot()
	case "GetRepoSnapshot":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetRepoSnapshotContext(r.Context(), req.Path)
		}
	case "ListRepos":
		res, err = a.svc.ListRepos()
	case "AddRepo":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.AddRepo(req.Path)
		}
	case "RemoveRepo":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.RemoveRepo(req.Path)
		}
	case "SetActiveRepo":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.SetActiveRepo(req.Path)
		}
	case "SetDiffPreferences":
		var req struct {
			ViewMode         string `json:"viewMode"`
			IgnoreWhitespace bool   `json:"ignoreWhitespace"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.SetDiffPreferences(req.ViewMode, req.IgnoreWhitespace)
		}
	case "GetRepoInfo":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetRepoInfo(req.Path)
		}
	case "ListBranches":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.ListBranches(req.Path)
		}
	case "CreateBranch":
		var req struct {
			Path       string `json:"path"`
			Branch     string `json:"branch"`
			StartPoint string `json:"startPoint"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.CreateBranch(req.Path, req.Branch, req.StartPoint)
		}
	case "SwitchBranch":
		var req struct {
			Path   string `json:"path"`
			Branch string `json:"branch"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.SwitchBranch(req.Path, req.Branch)
		}
	case "CheckoutRemoteBranch":
		var req struct {
			Path         string `json:"path"`
			RemoteBranch string `json:"remoteBranch"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.CheckoutRemoteBranch(req.Path, req.RemoteBranch)
		}
	case "DeleteBranch":
		var req struct {
			Path   string `json:"path"`
			Branch string `json:"branch"`
			Force  bool   `json:"force"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.DeleteBranch(req.Path, req.Branch, req.Force)
		}
	case "GetIncomingCommits":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetIncomingCommits(req.Path)
		}
	case "FetchRemote":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.FetchRemote(req.Path)
		}
	case "PullBranch":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.PullBranch(req.Path)
		}
	case "PushBranch":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.PushBranch(req.Path)
		}
	case "CommitChanges":
		var req struct {
			Path        string   `json:"path"`
			Summary     string   `json:"summary"`
			Description string   `json:"description"`
			Paths       []string `json:"paths"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.CommitChanges(req.Path, req.Summary, req.Description, req.Paths)
		}
	case "AmendCommit":
		var req struct {
			Path        string   `json:"path"`
			Summary     string   `json:"summary"`
			Description string   `json:"description"`
			Paths       []string `json:"paths"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.AmendCommit(req.Path, req.Summary, req.Description, req.Paths)
		}
	case "UndoLastCommit":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.UndoLastCommit(req.Path)
		}
	case "DiscardChanges":
		var req struct {
			Path    string              `json:"path"`
			Targets []git.DiscardTarget `json:"targets"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.DiscardChanges(req.Path, req.Targets)
		}
	case "IgnoreFile":
		var req struct {
			Path     string `json:"path"`
			FilePath string `json:"filePath"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.IgnoreFile(req.Path, req.FilePath)
		}
	case "RevealFileInFinder":
		var req struct {
			Path     string `json:"path"`
			FilePath string `json:"filePath"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.RevealFileInFinder(req.Path, req.FilePath)
		}
	case "OpenFileInEditor":
		var req struct {
			Path     string `json:"path"`
			FilePath string `json:"filePath"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.OpenFileInEditor(req.Path, req.FilePath)
		}
	case "RevertCommit":
		var req struct {
			Path string `json:"path"`
			Hash string `json:"hash"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.RevertCommit(req.Path, req.Hash)
		}
	case "CreateTag":
		var req struct {
			Path       string `json:"path"`
			Name       string `json:"name"`
			TargetHash string `json:"targetHash"`
			Message    string `json:"message"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.CreateTag(req.Path, req.Name, req.TargetHash, req.Message)
		}
	case "DeleteTag":
		var req struct {
			Path string `json:"path"`
			Name string `json:"name"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.DeleteTag(req.Path, req.Name)
		}
	case "PushTag":
		var req struct {
			Path string `json:"path"`
			Name string `json:"name"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			err = a.svc.PushTag(req.Path, req.Name)
		}
	case "GetWorkingChanges":
		var req struct {
			Path string `json:"path"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetWorkingChanges(req.Path)
		}
	case "GetWorkingFileDiff":
		var req struct {
			Path             string `json:"path"`
			FilePath         string `json:"filePath"`
			OldPath          string `json:"oldPath"`
			Status           string `json:"status"`
			IgnoreWhitespace bool   `json:"ignoreWhitespace"`
			ForceLoad        bool   `json:"forceLoad"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetWorkingFileDiffContext(r.Context(), req.Path, req.FilePath, req.OldPath, req.Status, req.IgnoreWhitespace, req.ForceLoad)
		}
	case "GetCommits":
		var req struct {
			Path  string `json:"path"`
			Skip  int    `json:"skip"`
			Limit int    `json:"limit"`
			Query string `json:"query"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetCommits(req.Path, req.Skip, req.Limit, req.Query)
		}
	case "GetCommitDetail":
		var req struct {
			Path string `json:"path"`
			Hash string `json:"hash"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetCommitDetail(req.Path, req.Hash)
		}
	case "GetCommitFileDiff":
		var req struct {
			Path             string `json:"path"`
			Hash             string `json:"hash"`
			FilePath         string `json:"filePath"`
			OldPath          string `json:"oldPath"`
			IgnoreWhitespace bool   `json:"ignoreWhitespace"`
			ForceLoad        bool   `json:"forceLoad"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetCommitFileDiffContext(r.Context(), req.Path, req.Hash, req.FilePath, req.OldPath, req.IgnoreWhitespace, req.ForceLoad)
		}
	case "GetContributionActivity":
		var req struct {
			RepoPaths     []string `json:"repoPaths"`
			Year          int      `json:"year"`
			Author        string   `json:"author"`
			IncludeMerges bool     `json:"includeMerges"`
			AllBranches   bool     `json:"allBranches"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetContributionActivity(req.RepoPaths, req.Year, req.Author, req.IncludeMerges, req.AllBranches)
		}
	case "GetContributionCommits":
		var req struct {
			RepoPath      string `json:"repoPath"`
			StartDate     string `json:"startDate"`
			EndDate       string `json:"endDate"`
			Author        string `json:"author"`
			IncludeMerges bool   `json:"includeMerges"`
			AllBranches   bool   `json:"allBranches"`
		}
		if err = decodeJSONBody(r, &req); err == nil {
			res, err = a.svc.GetContributionCommits(req.RepoPath, req.StartDate, req.EndDate, req.Author, req.IncludeMerges, req.AllBranches)
		}
	default:
		writeJSONError(w, http.StatusNotFound, fmt.Sprintf("unknown rpc method: %s", method))
		return
	}

	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func decodeJSONBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 4<<20))
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return fmt.Errorf("invalid request body: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
