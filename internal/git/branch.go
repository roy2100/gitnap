package git

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// ListBranches returns all local branches sorted by most recent committer date,
// with the current and default branches marked and last active timestamps attached.
func ListBranches(path string) (BranchList, error) {
	top, err := resolveRepoRoot(path)
	if err != nil {
		return BranchList{}, err
	}

	list := BranchList{Branches: []BranchInfo{}}

	out, err := runGit(context.Background(), top,
		"for-each-ref",
		"--sort=-committerdate",
		"--format=%(HEAD)%00%(refname:short)%00%(committerdate:relative)%00%(committerdate:unix)",
		"refs/heads",
	)
	if err != nil {
		return BranchList{}, err
	}

	// Each entry is "<HEAD>\x00<shortname>\x00<relative>\x00<unix>" on its own line.
	// Ref names cannot contain newlines, so line splitting is safe while NUL keeps fields distinct.
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSuffix(line, "\x00")
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\x00", 4)
		if len(fields) < 2 {
			continue
		}
		marker := fields[0]
		name := fields[1]
		if name == "" {
			continue
		}
		var lastActive string
		var lastActiveAt int64
		if len(fields) >= 3 {
			lastActive = fields[2]
		}
		if len(fields) >= 4 {
			lastActiveAt, _ = strconv.ParseInt(strings.TrimSpace(fields[3]), 10, 64)
		}

		isCurrent := strings.TrimSpace(marker) == "*"
		list.Branches = append(list.Branches, BranchInfo{
			Name:         name,
			IsCurrent:    isCurrent,
			LastActive:   lastActive,
			LastActiveAt: lastActiveAt,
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

	// Also list remote-tracking branches (excluding symbolic */HEAD refs).
	if remOut, err := runGit(context.Background(), top,
		"for-each-ref",
		"--sort=-committerdate",
		"--format=%(refname:short)%00%(symref)%00%(committerdate:relative)%00%(committerdate:unix)",
		"refs/remotes",
	); err == nil {
		for _, line := range strings.Split(string(remOut), "\n") {
			line = strings.TrimSuffix(line, "\x00")
			if line == "" {
				continue
			}
			fields := strings.SplitN(line, "\x00", 4)
			if len(fields) < 2 {
				continue
			}
			name := strings.TrimSpace(fields[0])
			symref := strings.TrimSpace(fields[1])
			if name == "" || symref != "" || strings.HasSuffix(name, "/HEAD") {
				continue
			}
			var lastActive string
			var lastActiveAt int64
			if len(fields) >= 3 {
				lastActive = fields[2]
			}
			if len(fields) >= 4 {
				lastActiveAt, _ = strconv.ParseInt(strings.TrimSpace(fields[3]), 10, 64)
			}
			list.RemoteBranches = append(list.RemoteBranches, BranchInfo{
				Name:         name,
				IsCurrent:    false,
				LastActive:   lastActive,
				LastActiveAt: lastActiveAt,
			})
		}
	}

	return list, nil
}

func validateBranchName(top, branch string) (string, error) {
	name := strings.TrimSpace(branch)
	if name == "" || strings.HasPrefix(name, "-") {
		return "", errors.New("invalid branch name")
	}
	if _, err := runGit(context.Background(), top,
		"check-ref-format", "--branch", name); err != nil {
		return "", fmt.Errorf("invalid branch name %q", name)
	}
	return name, nil
}

// CreateBranch creates a new local branch at startPoint (or HEAD when empty)
// and switches to it, returning the refreshed repo state.
func CreateBranch(path, branch, startPoint string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	name, err := validateBranchName(top, branch)
	if err != nil {
		return RepoInfo{}, err
	}

	args := []string{"switch", "-c", name}
	if sp := strings.TrimSpace(startPoint); sp != "" {
		if strings.HasPrefix(sp, "-") {
			return RepoInfo{}, errors.New("invalid start point")
		}
		args = append(args, sp)
	}

	if _, err := runGit(context.Background(), top, args...); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}

// SwitchBranch checks out an existing local branch and returns the refreshed
// repo state. It never forces: when local changes would be overwritten,
// git refuses and the error is returned for the UI to display.
func SwitchBranch(path, branch string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	name, err := validateBranchName(top, branch)
	if err != nil {
		return RepoInfo{}, err
	}

	if _, err := runGit(context.Background(), top, "switch", name); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}

// CheckoutRemoteBranch checks out a remote-tracking branch (e.g. "origin/feat").
// If a local branch with the short name already exists, it switches to it;
// otherwise it creates a tracking local branch via `git switch --track`.
func CheckoutRemoteBranch(path, remoteBranch string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	ref := strings.TrimSpace(remoteBranch)
	if ref == "" || strings.HasPrefix(ref, "-") || !strings.Contains(ref, "/") {
		return RepoInfo{}, fmt.Errorf("invalid remote branch %q", remoteBranch)
	}
	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "refs/remotes/"+ref); err != nil {
		return RepoInfo{}, fmt.Errorf("remote branch %q not found", ref)
	}

	parts := strings.SplitN(ref, "/", 2)
	localName := parts[1]
	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "refs/heads/"+localName); err == nil {
		if _, err := runGit(context.Background(), top, "switch", localName); err != nil {
			return RepoInfo{}, err
		}
		return GetRepoInfo(top)
	}

	if _, err := runGit(context.Background(), top, "switch", "--track", ref); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}

// DeleteBranch deletes a non-current local branch using -d (safe) or -D (force).
func DeleteBranch(path, branch string, force bool) error {
	top, err := ValidateRepo(path)
	if err != nil {
		return err
	}

	name, err := validateBranchName(top, branch)
	if err != nil {
		return err
	}

	if curOut, err := runGit(context.Background(), top, "symbolic-ref", "--short", "HEAD"); err == nil {
		if strings.TrimSpace(string(curOut)) == name {
			return errors.New("cannot delete the currently checked-out branch")
		}
	}

	flag := "-d"
	if force {
		flag = "-D"
	}
	_, err = runGit(context.Background(), top, "branch", flag, "--", name)
	return err
}
