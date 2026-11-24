package git

import (
	"context"
	"errors"
	"strconv"
	"strings"
)

// GetSyncStatus inspects upstream tracking configuration and ahead/behind counts.
func GetSyncStatus(top string, hasCommits, isDetached bool) SyncStatus {
	if !hasCommits || isDetached {
		return SyncStatus{Remote: detectRemote(top)}
	}

	upOut, err := runGit(context.Background(), top, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
	if err != nil {
		return SyncStatus{
			HasUpstream: false,
			Remote:      detectRemote(top),
		}
	}

	upstream := strings.TrimSpace(string(upOut))
	remote := ""
	if parts := strings.SplitN(upstream, "/", 2); len(parts) > 0 {
		remote = parts[0]
	}

	status := SyncStatus{
		HasUpstream: true,
		Upstream:    upstream,
		Remote:      remote,
	}

	countOut, err := runGit(context.Background(), top, "rev-list", "--left-right", "--count", "HEAD...@{u}")
	if err == nil {
		fields := strings.Fields(strings.TrimSpace(string(countOut)))
		if len(fields) == 2 {
			status.Ahead, _ = strconv.Atoi(fields[0])
			status.Behind, _ = strconv.Atoi(fields[1])
		}
	}
	return status
}

func detectRemote(top string) string {
	out, err := runGit(context.Background(), top, "remote")
	if err != nil {
		return ""
	}
	first := ""
	for _, line := range strings.Split(string(out), "\n") {
		name := strings.TrimSpace(line)
		if name == "" {
			continue
		}
		if name == "origin" {
			return "origin"
		}
		if first == "" {
			first = name
		}
	}
	return first
}

func getUnpushedHashes(top string, sync SyncStatus) map[string]struct{} {
	var args []string
	switch {
	case sync.HasUpstream:
		if sync.Ahead == 0 {
			return nil
		}
		args = []string{"rev-list", "@{u}..HEAD"}
	case sync.Remote != "":
		args = []string{"rev-list", "HEAD", "--not", "--remotes"}
	default:
		return nil
	}

	out, err := runGit(context.Background(), top, args...)
	if err != nil {
		return nil
	}

	hashes := make(map[string]struct{})
	for _, line := range strings.Split(string(out), "\n") {
		h := strings.TrimSpace(line)
		if h != "" {
			hashes[h] = struct{}{}
		}
	}
	return hashes
}

// GetIncomingCommits lists commits present on the upstream tracking branch that
// have not yet been merged/pulled into HEAD (HEAD..@{u}).
func GetIncomingCommits(path string) ([]CommitSummary, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return nil, err
	}

	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "@{u}"); err != nil {
		return []CommitSummary{}, nil
	}

	out, err := runGit(context.Background(), top,
		"log",
		"--date-order",
		"--format=%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%ar%x1e",
		"HEAD..@{u}",
	)
	if err != nil {
		return nil, err
	}

	return parseCommitLog(out), nil
}

// FetchRemote runs `git fetch --prune <remote>` and returns refreshed RepoInfo.
func FetchRemote(path string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	info, err := GetRepoInfo(top)
	if err != nil {
		return RepoInfo{}, err
	}
	remote := info.Sync.Remote
	if remote == "" {
		return RepoInfo{}, errors.New("no remote configured")
	}

	if _, err := runGitNetwork(context.Background(), top, "fetch", "--prune", remote); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}

// PullBranch runs `git pull` on the current branch and returns refreshed RepoInfo.
func PullBranch(path string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	if _, err := runGitNetwork(context.Background(), top, "pull"); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}

// PushBranch pushes the current branch to its upstream, or publishes it with
// `git push -u <remote> <branch>` when no upstream is configured yet.
func PushBranch(path string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	info, err := GetRepoInfo(top)
	if err != nil {
		return RepoInfo{}, err
	}
	if info.IsDetached {
		return RepoInfo{}, errors.New("cannot push from a detached HEAD")
	}
	if !info.HasCommits {
		return RepoInfo{}, errors.New("cannot push an empty repository with no commits")
	}

	if info.Sync.HasUpstream {
		if _, err := runGitNetwork(context.Background(), top, "push"); err != nil {
			return RepoInfo{}, err
		}
	} else {
		if info.Sync.Remote == "" {
			return RepoInfo{}, errors.New("no remote configured")
		}
		if _, err := runGitNetwork(context.Background(), top, "push", "-u", info.Sync.Remote, info.Branch); err != nil {
			return RepoInfo{}, err
		}
	}

	return GetRepoInfo(top)
}
