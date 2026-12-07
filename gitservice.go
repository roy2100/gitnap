package main

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"gitnap/internal/git"
	"gitnap/internal/store"
)

const slowServiceCallThreshold = time.Second

func logServiceCall(op, repoPath string, start time.Time, err error, extra ...any) {
	elapsed := time.Since(start)
	level := slog.LevelInfo
	if err != nil {
		level = slog.LevelError
	} else if elapsed >= slowServiceCallThreshold {
		level = slog.LevelWarn
	}
	args := make([]any, 0, 4+len(extra)+2)
	args = append(args, "op", op, "duration_ms", elapsed.Milliseconds())
	if repoPath != "" {
		args = append(args, "repo", repoPath)
	}
	args = append(args, extra...)
	if err != nil {
		args = append(args, "err", err)
	}
	slog.Log(context.Background(), level, "git service call", args...)
}

func observeCall[T any](op, repoPath string, fn func() (T, error)) (T, error) {
	start := time.Now()
	res, err := fn()
	logServiceCall(op, repoPath, start, err)
	return res, err
}

func observeErr(op, repoPath string, fn func() error) error {
	start := time.Now()
	err := fn()
	logServiceCall(op, repoPath, start, err)
	return err
}

// StartupSnapshot is returned by GetStartupSnapshot to hydrate the frontend
// in a single IPC call, prewarmed in parallel with WKWebView initialization.
type StartupSnapshot struct {
	Config       store.Config      `json:"config"`
	ActiveRepo   string            `json:"activeRepo"`
	RepoInfo     *git.RepoInfo     `json:"repoInfo,omitempty"`
	Changes      []git.ChangedFile `json:"changes"`
	FirstDiff    *git.DiffResult   `json:"firstDiff,omitempty"`
	FirstDiffKey string            `json:"firstDiffKey,omitempty"`
	Error        string            `json:"error,omitempty"`
}

// GitService exposes repository management and Git operations to the frontend.
type GitService struct {
	store              *store.Store
	appStart           time.Time
	onActiveRepoChange func(activeRepo string)
	prewarmMu          sync.Mutex
	prewarmDone        chan struct{}
	prewarmData        StartupSnapshot
	prewarmUsed        bool
}

// NewGitService creates a GitService backed by the given repository store.
func NewGitService(s *store.Store) *GitService {
	return &GitService{store: s}
}

func (s *GitService) setAppStart(t time.Time) {
	s.appStart = t
}

func (s *GitService) prewarmStartup(cfg store.Config) {
	done := make(chan struct{})
	s.prewarmMu.Lock()
	s.prewarmDone = done
	s.prewarmUsed = false
	s.prewarmMu.Unlock()

	go func() {
		defer close(done)
		snap := s.buildStartupSnapshot(cfg)
		s.prewarmMu.Lock()
		s.prewarmData = snap
		s.prewarmMu.Unlock()
	}()
}

func (s *GitService) buildStartupSnapshot(cfg store.Config) StartupSnapshot {
	start := time.Now()
	initialPath := cfg.ActiveRepo
	if initialPath == "" && len(cfg.Repos) > 0 {
		initialPath = cfg.Repos[0].Path
	}

	snap := StartupSnapshot{
		Config:     cfg,
		ActiveRepo: initialPath,
		Changes:    []git.ChangedFile{},
	}
	if initialPath == "" {
		return snap
	}

	repoSnap, err := git.GetRepoSnapshot(initialPath)
	if err != nil {
		snap.Error = err.Error()
		slog.Warn("startup snapshot failed",
			"repo", initialPath,
			"duration_ms", time.Since(start).Milliseconds(),
			"err", err,
		)
		return snap
	}

	info := repoSnap.Info
	snap.RepoInfo = &info
	snap.Changes = repoSnap.Changes

	if len(repoSnap.Changes) > 0 {
		first := repoSnap.Changes[0]
		diffRes, err := git.GetWorkingFileDiffWithHead(
			info.Path,
			first.Path,
			first.OldPath,
			first.Status,
			info.HasCommits,
			cfg.IgnoreWhitespace,
			false,
		)
		if err == nil {
			snap.FirstDiff = &diffRes
			snap.FirstDiffKey = first.Status + ":" + first.OldPath + ":" + first.Path
		} else {
			slog.Warn("startup first diff failed",
				"repo", info.Path,
				"file", first.Path,
				"err", err,
			)
		}
	}

	slog.Info("startup snapshot built",
		"repo", initialPath,
		"duration_ms", time.Since(start).Milliseconds(),
		"changes_count", len(snap.Changes),
		"has_first_diff", snap.FirstDiff != nil,
	)

	return snap
}

func (s *GitService) GetStartupSnapshot() (StartupSnapshot, error) {
	start := time.Now()
	s.prewarmMu.Lock()
	done := s.prewarmDone
	used := s.prewarmUsed
	if done != nil && !used {
		s.prewarmUsed = true
		s.prewarmMu.Unlock()
		<-done
		s.prewarmMu.Lock()
		snap := s.prewarmData
		s.prewarmMu.Unlock()
		args := []any{
			"prewarmed", true,
			"duration_ms", time.Since(start).Milliseconds(),
			"repo", snap.ActiveRepo,
			"changes_count", len(snap.Changes),
		}
		if !s.appStart.IsZero() {
			args = append(args, "startup_total_ms", time.Since(s.appStart).Milliseconds())
		}
		slog.Info("startup snapshot served", args...)
		return snap, nil
	}
	s.prewarmMu.Unlock()

	cfg, err := s.store.Load()
	if err != nil {
		logServiceCall("GetStartupSnapshot", "", start, err)
		return StartupSnapshot{}, err
	}
	snap := s.buildStartupSnapshot(cfg)
	slog.Info("startup snapshot served",
		"prewarmed", false,
		"duration_ms", time.Since(start).Milliseconds(),
		"repo", snap.ActiveRepo,
		"changes_count", len(snap.Changes),
	)
	return snap, nil
}

func (s *GitService) GetRepoSnapshot(path string) (git.RepoSnapshot, error) {
	return observeCall("GetRepoSnapshot", path, func() (git.RepoSnapshot, error) {
		return git.GetRepoSnapshot(path)
	})
}

func (s *GitService) setOnActiveRepoChange(fn func(activeRepo string)) {
	s.onActiveRepoChange = fn
}

func (s *GitService) notifyActiveRepoChange(activeRepo string) {
	if s.onActiveRepoChange != nil {
		s.onActiveRepoChange(activeRepo)
	}
}

func (s *GitService) ListRepos() (store.Config, error) {
	return observeCall("ListRepos", "", func() (store.Config, error) {
		return s.store.Load()
	})
}

func (s *GitService) AddRepo(path string) (git.RepoInfo, error) {
	return observeCall("AddRepo", path, func() (git.RepoInfo, error) {
		root, err := git.ValidateRepo(path)
		if err != nil {
			return git.RepoInfo{}, err
		}
		info, err := git.GetRepoInfo(root)
		if err != nil {
			return git.RepoInfo{}, err
		}
		cfg, err := s.store.AddRepo(info.Path, info.Name)
		if err != nil {
			return git.RepoInfo{}, err
		}
		s.notifyActiveRepoChange(cfg.ActiveRepo)
		return info, nil
	})
}

func (s *GitService) RemoveRepo(path string) (store.Config, error) {
	return observeCall("RemoveRepo", path, func() (store.Config, error) {
		cfg, err := s.store.RemoveRepo(path)
		if err != nil {
			return store.Config{}, err
		}
		s.notifyActiveRepoChange(cfg.ActiveRepo)
		return cfg, nil
	})
}

func (s *GitService) SetActiveRepo(path string) (git.RepoInfo, error) {
	return observeCall("SetActiveRepo", path, func() (git.RepoInfo, error) {
		cfg, err := s.store.SetActiveRepo(path)
		if err != nil {
			return git.RepoInfo{}, err
		}
		s.notifyActiveRepoChange(cfg.ActiveRepo)
		return git.GetRepoInfo(path)
	})
}

func (s *GitService) SetDiffPreferences(viewMode string, ignoreWhitespace bool) error {
	return observeErr("SetDiffPreferences", "", func() error {
		_, err := s.store.SetDiffPreferences(viewMode, ignoreWhitespace)
		return err
	})
}

func (s *GitService) PickRepositoryFolder() (string, error) {
	app := application.Get()
	if app == nil {
		return "", fmt.Errorf("application is not initialized")
	}

	dlg := app.Dialog.OpenFile().
		CanChooseDirectories(true).
		CanChooseFiles(false).
		CanCreateDirectories(false).
		ShowHiddenFiles(false).
		SetTitle("Select Local Git Repository").
		SetButtonText("Select")

	if win := app.Window.Current(); win != nil {
		dlg.AttachToWindow(win)
	}

	selected, err := dlg.PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	return selected, nil
}

func (s *GitService) GetRepoInfo(path string) (git.RepoInfo, error) {
	return observeCall("GetRepoInfo", path, func() (git.RepoInfo, error) {
		return git.GetRepoInfo(path)
	})
}

func (s *GitService) ListBranches(path string) (git.BranchList, error) {
	return observeCall("ListBranches", path, func() (git.BranchList, error) {
		return git.ListBranches(path)
	})
}

func (s *GitService) SwitchBranch(path, branch string) (git.RepoInfo, error) {
	return observeCall("SwitchBranch", path, func() (git.RepoInfo, error) {
		return git.SwitchBranch(path, branch)
	})
}

func (s *GitService) DeleteBranch(path, branch string, force bool) error {
	return observeErr("DeleteBranch", path, func() error {
		return git.DeleteBranch(path, branch, force)
	})
}

func (s *GitService) GetIncomingCommits(path string) ([]git.CommitSummary, error) {
	return observeCall("GetIncomingCommits", path, func() ([]git.CommitSummary, error) {
		return git.GetIncomingCommits(path)
	})
}

func (s *GitService) FetchRemote(path string) (git.RepoInfo, error) {
	return observeCall("FetchRemote", path, func() (git.RepoInfo, error) {
		return git.FetchRemote(path)
	})
}

func (s *GitService) PullBranch(path string) (git.RepoInfo, error) {
	return observeCall("PullBranch", path, func() (git.RepoInfo, error) {
		return git.PullBranch(path)
	})
}

func (s *GitService) PushBranch(path string) (git.RepoInfo, error) {
	return observeCall("PushBranch", path, func() (git.RepoInfo, error) {
		return git.PushBranch(path)
	})
}

func (s *GitService) CommitChanges(path, summary, description string, paths []string) (git.RepoInfo, error) {
	return observeCall("CommitChanges", path, func() (git.RepoInfo, error) {
		return git.CommitChanges(path, summary, description, paths)
	})
}

func (s *GitService) GetWorkingChanges(path string) ([]git.ChangedFile, error) {
	return observeCall("GetWorkingChanges", path, func() ([]git.ChangedFile, error) {
		return git.GetWorkingChanges(path)
	})
}

func (s *GitService) GetWorkingFileDiff(path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return observeCall("GetWorkingFileDiff", path, func() (git.DiffResult, error) {
		return git.GetWorkingFileDiff(path, filePath, oldPath, status, ignoreWhitespace, forceLoad)
	})
}

func (s *GitService) GetCommits(path string, skip, limit int, query string) ([]git.CommitSummary, error) {
	return observeCall("GetCommits", path, func() ([]git.CommitSummary, error) {
		return git.GetCommits(path, skip, limit, query)
	})
}

func (s *GitService) GetCommitDetail(path, hash string) (git.CommitDetail, error) {
	return observeCall("GetCommitDetail", path, func() (git.CommitDetail, error) {
		return git.GetCommitDetail(path, hash)
	})
}

func (s *GitService) GetCommitFileDiff(path, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return observeCall("GetCommitFileDiff", path, func() (git.DiffResult, error) {
		return git.GetCommitFileDiff(path, hash, filePath, oldPath, ignoreWhitespace, forceLoad)
	})
}

func (s *GitService) GetContributionActivity(repoPaths []string, year int, author string, includeMerges, allBranches bool) (git.ContributionReport, error) {
	return observeCall("GetContributionActivity", "", func() (git.ContributionReport, error) {
		cfg, err := s.store.Load()
		if err != nil {
			return git.ContributionReport{}, err
		}

		nameByPath := make(map[string]string, len(cfg.Repos))
		for _, r := range cfg.Repos {
			nameByPath[r.Path] = r.Name
		}

		var specs []git.ActivityRepoSpec
		if len(repoPaths) == 0 {
			specs = make([]git.ActivityRepoSpec, 0, len(cfg.Repos))
			for _, r := range cfg.Repos {
				specs = append(specs, git.ActivityRepoSpec{
					Path: r.Path,
					Name: r.Name,
				})
			}
		} else {
			specs = make([]git.ActivityRepoSpec, 0, len(repoPaths))
			for _, p := range repoPaths {
				specs = append(specs, git.ActivityRepoSpec{
					Path: p,
					Name: nameByPath[p],
				})
			}
		}

		return git.GetContributionReport(specs, year, author, includeMerges, allBranches)
	})
}

func (s *GitService) GetContributionCommits(repoPath, startDate, endDate, author string, includeMerges, allBranches bool) ([]git.ActivityCommit, error) {
	return observeCall("GetContributionCommits", repoPath, func() ([]git.ActivityCommit, error) {
		return git.GetContributionCommits(repoPath, startDate, endDate, author, includeMerges, allBranches)
	})
}
