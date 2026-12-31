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
