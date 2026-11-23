package git

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// ListBranches returns all local branches with the current and default
// branches marked. Output is NUL-delimited so odd branch names stay intact.
func ListBranches(path string) (BranchList, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return BranchList{}, err
	}

	list := BranchList{Branches: []BranchInfo{}}

	out, err := runGit(context.Background(), top,
		"for-each-ref", "--format=%(HEAD)%00%(refname:short)", "refs/heads")
	if err != nil {
		return BranchList{}, err
	}

	// Each entry is "<HEAD-marker>\x00<shortname>" on its own line ("*"
	// marks HEAD). Ref names cannot contain newlines, so line splitting is
	// safe; the NUL keeps marker and name apart.
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSuffix(line, "\x00")
		if line == "" {
			continue
		}
		marker, name, ok := strings.Cut(line, "\x00")
		if !ok || name == "" {
			continue
		}
		isCurrent := strings.TrimSpace(marker) == "*"
		list.Branches = append(list.Branches, BranchInfo{
			Name:      name,
			IsCurrent: isCurrent,
		})
		if isCurrent {
			list.Current = name
		}
	}

	// Default branch comes from the origin/HEAD symref; empty when there is
	// no origin remote (local-only repos).
	if defOut, err := runGit(context.Background(), top,
		"symbolic-ref", "refs/remotes/origin/HEAD"); err == nil {
		ref := strings.TrimSpace(string(defOut))
		if name, ok := strings.CutPrefix(ref, "refs/remotes/origin/"); ok && name != "" {
			list.DefaultBranch = name
		}
	}

	return list, nil
}

// SwitchBranch checks out an existing local branch and returns the refreshed
// repo state. It never forces: when local changes would be overwritten,
// git refuses and the error is returned for the UI to display.
func SwitchBranch(path, branch string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	name := strings.TrimSpace(branch)
	if name == "" || strings.HasPrefix(name, "-") {
		return RepoInfo{}, errors.New("invalid branch name")
	}
	if _, err := runGit(context.Background(), top,
		"check-ref-format", "--branch", name); err != nil {
		return RepoInfo{}, fmt.Errorf("invalid branch name %q", name)
	}

	if _, err := runGit(context.Background(), top, "switch", name); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}
