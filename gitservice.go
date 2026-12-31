package main

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"gitnap/internal/git"
	"gitnap/internal/store"
)

const slowServiceCallThreshold = time.Second

func logServiceCall(op, repoPath string, start time.Time, err error, extra ...any) {
	elapsed := time.Since(start)
	level := slog.LevelInfo
	if errors.Is(err, context.Canceled) {
		level = slog.LevelDebug
	} else if err != nil {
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
	coord              *git.RepoCoordinator
	diffCache          *git.DiffCache
	appStart           time.Time
	onActiveRepoChange func(activeRepo string)
	prewarmMu          sync.Mutex
	prewarmDone        chan struct{}
	prewarmData        StartupSnapshot
	prewarmUsed        bool
}

// NewGitService creates a GitService backed by the given repository store.
func NewGitService(s *store.Store) *GitService {
	return &GitService{
		store:     s,
		coord:     git.NewRepoCoordinator(),
		diffCache: git.NewDiffCache(git.DefaultDiffCacheMaxBytes, git.DefaultDiffCacheMaxEntryBytes),
	}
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
	return s.GetRepoSnapshotContext(context.Background(), path)
}

func (s *GitService) GetRepoSnapshotContext(ctx context.Context, path string) (git.RepoSnapshot, error) {
	return observeCall("GetRepoSnapshot", path, func() (git.RepoSnapshot, error) {
		return s.coord.Snapshot(ctx, path, func(flightCtx context.Context) (git.RepoSnapshot, error) {
			return git.GetRepoSnapshotContext(flightCtx, path)
		})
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
		s.diffCache.InvalidateRepo(path)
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

func (s *GitService) CreateBranch(path, branch, startPoint string) (git.RepoInfo, error) {
	return observeCall("CreateBranch", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.CreateBranch(path, branch, startPoint)
			return e
		})
		return info, err
	})
}

func (s *GitService) SwitchBranch(path, branch string) (git.RepoInfo, error) {
	return observeCall("SwitchBranch", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.SwitchBranch(path, branch)
			return e
		})
		return info, err
	})
}

func (s *GitService) CheckoutRemoteBranch(path, remoteBranch string) (git.RepoInfo, error) {
	return observeCall("CheckoutRemoteBranch", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.CheckoutRemoteBranch(path, remoteBranch)
			return e
		})
		return info, err
	})
}

func (s *GitService) DeleteBranch(path, branch string, force bool) error {
	return observeErr("DeleteBranch", path, func() error {
		return s.coord.Write(context.Background(), path, func() error {
			return git.DeleteBranch(path, branch, force)
		})
	})
}

func (s *GitService) GetIncomingCommits(path string) ([]git.CommitSummary, error) {
	return observeCall("GetIncomingCommits", path, func() ([]git.CommitSummary, error) {
		return git.GetIncomingCommits(path)
	})
}

func (s *GitService) FetchRemote(path string) (git.RepoInfo, error) {
	return observeCall("FetchRemote", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.FetchRemote(path)
			return e
		})
		return info, err
	})
}

func (s *GitService) PullBranch(path string) (git.RepoInfo, error) {
	return observeCall("PullBranch", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.PullBranch(path)
			return e
		})
		return info, err
	})
}

func (s *GitService) PushBranch(path string) (git.RepoInfo, error) {
	return observeCall("PushBranch", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.PushBranch(path)
			return e
		})
		return info, err
	})
}

func (s *GitService) CommitChanges(path, summary, description string, paths []string) (git.RepoInfo, error) {
	return observeCall("CommitChanges", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.CommitChanges(path, summary, description, paths)
			return e
		})
		return info, err
	})
}

func (s *GitService) AmendCommit(path, summary, description string, paths []string) (git.RepoInfo, error) {
	return observeCall("AmendCommit", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.AmendCommit(path, summary, description, paths)
			return e
		})
		return info, err
	})
}

func (s *GitService) UndoLastCommit(path string) (git.UndoCommitResult, error) {
	return observeCall("UndoLastCommit", path, func() (git.UndoCommitResult, error) {
		var res git.UndoCommitResult
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			res, e = git.UndoLastCommit(path)
			return e
		})
		return res, err
	})
}

func (s *GitService) DiscardChanges(path string, targets []git.DiscardTarget) (git.RepoInfo, error) {
	return observeCall("DiscardChanges", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.DiscardChanges(path, targets)
			return e
		})
		return info, err
	})
}

func (s *GitService) IgnoreFile(path, filePath string) (git.RepoInfo, error) {
	return observeCall("IgnoreFile", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.IgnoreFile(path, filePath)
			return e
		})
		return info, err
	})
}

func (s *GitService) RevealFileInFinder(path, filePath string) error {
	return observeErr("RevealFileInFinder", path, func() error {
		return revealFileInFinder(path, filePath)
	})
}

func (s *GitService) OpenFileInEditor(path, filePath string) error {
	return observeErr("OpenFileInEditor", path, func() error {
		return openFileInVSCode(path, filePath)
	})
}

func (s *GitService) RevertCommit(path, hash string) (git.RepoInfo, error) {
	return observeCall("RevertCommit", path, func() (git.RepoInfo, error) {
		var info git.RepoInfo
		err := s.coord.Write(context.Background(), path, func() error {
			var e error
			info, e = git.RevertCommit(path, hash)
			return e
		})
		return info, err
	})
}

func (s *GitService) CreateTag(path, name, targetHash, message string) error {
	return observeErr("CreateTag", path, func() error {
		return s.coord.Write(context.Background(), path, func() error {
			return git.CreateTag(path, name, targetHash, message)
		})
	})
}

func (s *GitService) DeleteTag(path, name string) error {
	return observeErr("DeleteTag", path, func() error {
		return s.coord.Write(context.Background(), path, func() error {
			return git.DeleteTag(path, name)
		})
	})
}

func (s *GitService) PushTag(path, name string) error {
	return observeErr("PushTag", path, func() error {
		return s.coord.Write(context.Background(), path, func() error {
			return git.PushTag(path, name)
		})
	})
}

func (s *GitService) GetWorkingChanges(path string) ([]git.ChangedFile, error) {
	return observeCall("GetWorkingChanges", path, func() ([]git.ChangedFile, error) {
		return git.GetWorkingChanges(path)
	})
}

func (s *GitService) GetWorkingFileDiff(path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return s.GetWorkingFileDiffContext(context.Background(), path, filePath, oldPath, status, ignoreWhitespace, forceLoad)
}

func (s *GitService) GetWorkingFileDiffContext(ctx context.Context, path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return observeCall("GetWorkingFileDiff", path, func() (git.DiffResult, error) {
		var res git.DiffResult
		err := s.coord.Read(ctx, path, func(readCtx context.Context) error {
			var e error
			res, e = git.GetWorkingFileDiffContext(readCtx, path, filePath, oldPath, status, ignoreWhitespace, forceLoad)
			return e
		})
		return res, err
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
	return s.GetCommitFileDiffContext(context.Background(), path, hash, filePath, oldPath, ignoreWhitespace, forceLoad)
}

func (s *GitService) GetCommitFileDiffContext(ctx context.Context, path, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return observeCall("GetCommitFileDiff", path, func() (git.DiffResult, error) {
		cacheable := git.IsCanonicalCommitSHA(hash)
		var cacheKey string
		var gen uint64
		if cacheable {
			cacheKey = git.CommitDiffCacheKey(path, hash, filePath, oldPath, ignoreWhitespace, forceLoad)
			if cached, ok := s.diffCache.Get(cacheKey); ok {
				return cached, nil
			}
			gen = s.diffCache.Generation(path)
		}

		var res git.DiffResult
		err := s.coord.Read(ctx, path, func(readCtx context.Context) error {
			var e error
			res, e = git.GetCommitFileDiffContext(readCtx, path, hash, filePath, oldPath, ignoreWhitespace, forceLoad)
			return e
		})
		if err == nil && cacheable {
			s.diffCache.SetIfGeneration(path, gen, cacheKey, res)
		}
		return res, err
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
