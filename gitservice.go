package main

import (
	"fmt"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mygit/internal/git"
	"mygit/internal/store"
)

// GitService exposes repository management and Git operations to the frontend.
type GitService struct {
	store              *store.Store
	onActiveRepoChange func(activeRepo string)
}

// NewGitService creates a GitService backed by the given repository store.
func NewGitService(s *store.Store) *GitService {
	return &GitService{store: s}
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
	return s.store.Load()
}

func (s *GitService) AddRepo(path string) (git.RepoInfo, error) {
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
}

func (s *GitService) RemoveRepo(path string) (store.Config, error) {
	cfg, err := s.store.RemoveRepo(path)
	if err != nil {
		return store.Config{}, err
	}
	s.notifyActiveRepoChange(cfg.ActiveRepo)
	return cfg, nil
}

func (s *GitService) SetActiveRepo(path string) (git.RepoInfo, error) {
	cfg, err := s.store.SetActiveRepo(path)
	if err != nil {
		return git.RepoInfo{}, err
	}
	s.notifyActiveRepoChange(cfg.ActiveRepo)
	return git.GetRepoInfo(path)
}

func (s *GitService) SetDiffPreferences(viewMode string, ignoreWhitespace bool) error {
	_, err := s.store.SetDiffPreferences(viewMode, ignoreWhitespace)
	return err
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
	return git.GetRepoInfo(path)
}

func (s *GitService) ListBranches(path string) (git.BranchList, error) {
	return git.ListBranches(path)
}

func (s *GitService) SwitchBranch(path, branch string) (git.RepoInfo, error) {
	return git.SwitchBranch(path, branch)
}

func (s *GitService) DeleteBranch(path, branch string, force bool) error {
	return git.DeleteBranch(path, branch, force)
}

func (s *GitService) GetIncomingCommits(path string) ([]git.CommitSummary, error) {
	return git.GetIncomingCommits(path)
}

func (s *GitService) FetchRemote(path string) (git.RepoInfo, error) {
	return git.FetchRemote(path)
}

func (s *GitService) PullBranch(path string) (git.RepoInfo, error) {
	return git.PullBranch(path)
}

func (s *GitService) PushBranch(path string) (git.RepoInfo, error) {
	return git.PushBranch(path)
}

func (s *GitService) CommitChanges(path, summary, description string, paths []string) (git.RepoInfo, error) {
	return git.CommitChanges(path, summary, description, paths)
}

func (s *GitService) GetWorkingChanges(path string) ([]git.ChangedFile, error) {
	return git.GetWorkingChanges(path)
}

func (s *GitService) GetWorkingFileDiff(path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return git.GetWorkingFileDiff(path, filePath, oldPath, status, ignoreWhitespace, forceLoad)
}

func (s *GitService) GetCommits(path string, skip, limit int, query string) ([]git.CommitSummary, error) {
	return git.GetCommits(path, skip, limit, query)
}

func (s *GitService) GetCommitDetail(path, hash string) (git.CommitDetail, error) {
	return git.GetCommitDetail(path, hash)
}

func (s *GitService) GetCommitFileDiff(path, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) (git.DiffResult, error) {
	return git.GetCommitFileDiff(path, hash, filePath, oldPath, ignoreWhitespace, forceLoad)
}
