package git

import (
	"context"
	"errors"
	"strings"
)

// CommitChanges stages the selected file paths, unstages any unselected staged
// files so the commit contains exactly selectedPaths, and creates a commit.
func CommitChanges(path, summary, description string, selectedPaths []string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	trimmedSummary := strings.TrimSpace(summary)
	if trimmedSummary == "" {
		return RepoInfo{}, errors.New("commit summary cannot be empty")
	}
	if len(selectedPaths) == 0 {
		return RepoInfo{}, errors.New("no files selected to commit")
	}

	selectedSet := make(map[string]bool, len(selectedPaths))
	for _, p := range selectedPaths {
		if p != "" {
			selectedSet[p] = true
		}
	}
	if len(selectedSet) == 0 {
		return RepoInfo{}, errors.New("no files selected to commit")
	}

	changes, err := GetWorkingChanges(top)
	if err != nil {
		return RepoInfo{}, err
	}

	hasHead := true
	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "HEAD"); err != nil {
		hasHead = false
	}

	var toUnstage []string
	var toStage []string
	for _, ch := range changes {
		if selectedSet[ch.Path] {
			toStage = append(toStage, ch.Path)
		} else if ch.Staged {
			if ch.OldPath != "" && ch.OldPath != ch.Path {
				toUnstage = append(toUnstage, ch.OldPath)
			}
			toUnstage = append(toUnstage, ch.Path)
		}
	}

	if len(toStage) == 0 {
		return RepoInfo{}, errors.New("selected files have no local changes")
	}

	if len(toUnstage) > 0 {
		if hasHead {
			args := append([]string{"reset", "HEAD", "--"}, toUnstage...)
			if _, err := runGit(context.Background(), top, args...); err != nil {
				return RepoInfo{}, err
			}
		} else {
			args := append([]string{"rm", "--cached", "-f", "--"}, toUnstage...)
			if _, err := runGit(context.Background(), top, args...); err != nil {
				return RepoInfo{}, err
			}
		}
	}

	stageArgs := append([]string{"add", "--"}, toStage...)
	if _, err := runGit(context.Background(), top, stageArgs...); err != nil {
		return RepoInfo{}, err
	}

	commitArgs := []string{"commit", "-m", trimmedSummary}
	if trimmedDesc := strings.TrimSpace(description); trimmedDesc != "" {
		commitArgs = append(commitArgs, "-m", trimmedDesc)
	}
	if _, err := runGit(context.Background(), top, commitArgs...); err != nil {
		return RepoInfo{}, err
	}

	return GetRepoInfo(top)
}

// RevertCommit creates a new commit that reverts the specified commit hash.
// For merge commits, it automatically passes `-m 1` (mainline parent 1).
func RevertCommit(path, hash string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	target := strings.TrimSpace(hash)
	if target == "" || strings.HasPrefix(target, "-") {
		return RepoInfo{}, errors.New("invalid commit hash")
	}

	args := []string{"revert", "--no-edit"}
	// Detect merge commits (more than one parent) so `-m 1` can be supplied.
	if parentsOut, err := runGit(context.Background(), top, "rev-list", "--parents", "-n", "1", target); err == nil {
		if len(strings.Fields(strings.TrimSpace(string(parentsOut)))) > 2 {
			args = append(args, "-m", "1")
		}
	}
	args = append(args, target)

	if _, err := runGit(context.Background(), top, args...); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}

// UndoLastCommit soft-resets HEAD~1 (or deletes the unborn HEAD ref for the
// initial commit) so the commit's changes stay staged, and returns the undone
// commit's subject and body for refilling the commit composer.
func UndoLastCommit(path string) (UndoCommitResult, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return UndoCommitResult{}, err
	}

	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "HEAD"); err != nil {
		return UndoCommitResult{}, errors.New("repository has no commits to undo")
	}

	metaOut, err := runGit(context.Background(), top, "log", "-1", "--format=%s%x1f%b", "HEAD")
	if err != nil {
		return UndoCommitResult{}, err
	}
	parts := strings.SplitN(string(metaOut), "\x1f", 2)
	summary := strings.TrimSpace(parts[0])
	description := ""
	if len(parts) > 1 {
		description = strings.TrimSpace(parts[1])
	}

	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "HEAD~1"); err == nil {
		if _, err := runGit(context.Background(), top, "reset", "--soft", "HEAD~1"); err != nil {
			return UndoCommitResult{}, err
		}
	} else {
		// Root commit: remove HEAD ref while keeping index and working tree intact.
		if _, err := runGit(context.Background(), top, "update-ref", "-d", "HEAD"); err != nil {
			return UndoCommitResult{}, err
		}
	}

	info, err := GetRepoInfo(top)
	if err != nil {
		return UndoCommitResult{}, err
	}
	return UndoCommitResult{
		Info:        info,
		Summary:     summary,
		Description: description,
	}, nil
}

// AmendCommit amends HEAD with the provided summary/description and optional
// selected working changes. When selectedPaths is empty, performs a message-only
// amend (leaving any already-staged changes untouched or amending HEAD cleanly).
func AmendCommit(path, summary, description string, selectedPaths []string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	trimmedSummary := strings.TrimSpace(summary)
	if trimmedSummary == "" {
		return RepoInfo{}, errors.New("commit summary cannot be empty")
	}

	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "HEAD"); err != nil {
		return RepoInfo{}, errors.New("cannot amend: repository has no commits yet")
	}

	selectedSet := make(map[string]bool, len(selectedPaths))
	for _, p := range selectedPaths {
		if p != "" {
			selectedSet[p] = true
		}
	}

	changes, err := GetWorkingChanges(top)
	if err != nil {
		return RepoInfo{}, err
	}

	var toUnstage []string
	var toStage []string
	for _, ch := range changes {
		if selectedSet[ch.Path] {
			toStage = append(toStage, ch.Path)
		} else if ch.Staged {
			if ch.OldPath != "" && ch.OldPath != ch.Path {
				toUnstage = append(toUnstage, ch.OldPath)
			}
			toUnstage = append(toUnstage, ch.Path)
		}
	}

	if len(toUnstage) > 0 {
		args := append([]string{"reset", "HEAD", "--"}, toUnstage...)
		if _, err := runGit(context.Background(), top, args...); err != nil {
			return RepoInfo{}, err
		}
	}

	if len(toStage) > 0 {
		stageArgs := append([]string{"add", "--"}, toStage...)
		if _, err := runGit(context.Background(), top, stageArgs...); err != nil {
			return RepoInfo{}, err
		}
	}

	commitArgs := []string{"commit", "--amend", "-m", trimmedSummary}
	if trimmedDesc := strings.TrimSpace(description); trimmedDesc != "" {
		commitArgs = append(commitArgs, "-m", trimmedDesc)
	}
	if _, err := runGit(context.Background(), top, commitArgs...); err != nil {
		return RepoInfo{}, err
	}

	return GetRepoInfo(top)
}
