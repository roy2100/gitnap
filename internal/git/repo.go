package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const emptyTreeHash = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

// resolveRepoRoot fast-paths repository root validation when path already
// points directly at a repository root containing `.git`, avoiding an extra
// `git rev-parse --show-toplevel` subprocess.
func resolveRepoRoot(path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", errors.New("repository path cannot be empty")
	}
	clean := filepath.Clean(path)
	if _, err := os.Stat(filepath.Join(clean, ".git")); err == nil {
		return clean, nil
	}
	return ValidateRepo(path)
}

// ValidateRepo resolves path to the Git repository top-level directory.
func ValidateRepo(path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", errors.New("repository path cannot be empty")
	}
	out, err := runGit(context.Background(), path, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", fmt.Errorf("not a valid git repository: %w", err)
	}
	top := strings.TrimSpace(string(out))
	if top == "" {
		return "", errors.New("failed to determine git repository root")
	}
	return filepath.Clean(top), nil
}

// GetRepoSnapshot collects repository metadata, sync status, and working-tree
// changes in a single `git status --porcelain=v2 --branch -z -uall` invocation.
func GetRepoSnapshot(path string) (RepoSnapshot, error) {
	return GetRepoSnapshotContext(context.Background(), path)
}

// GetRepoSnapshotContext is the context-aware variant of GetRepoSnapshot.
func GetRepoSnapshotContext(ctx context.Context, path string) (RepoSnapshot, error) {
	top, err := resolveRepoRoot(path)
	if err != nil {
		return RepoSnapshot{}, err
	}

	out, err := runGit(ctx, top, "status", "--porcelain=v2", "--branch", "-z", "-uall")
	if err != nil {
		return RepoSnapshot{}, err
	}

	parsed := ParseStatusPorcelainV2Z(out)
	hasCommits := parsed.BranchOID != "" && parsed.BranchOID != "(initial)"

	info := RepoInfo{
		Path:         top,
		Name:         filepath.Base(top),
		HasCommits:   hasCommits,
		ChangedCount: len(parsed.Changes),
	}

	switch {
	case parsed.BranchHead == "(detached)":
		info.IsDetached = true
		short := parsed.BranchOID
		if len(short) > 7 {
			short = short[:7]
		}
		info.Branch = "HEAD detached at " + short
	case parsed.BranchHead != "":
		info.Branch = parsed.BranchHead
	default:
		info.Branch = "HEAD (unborn)"
	}

	if parsed.Upstream != "" && hasCommits && !info.IsDetached {
		remote := ""
		if parts := strings.SplitN(parsed.Upstream, "/", 2); len(parts) > 0 {
			remote = parts[0]
		}
		info.Sync = SyncStatus{
			HasUpstream: true,
			Upstream:    parsed.Upstream,
			Remote:      remote,
			Ahead:       parsed.Ahead,
			Behind:      parsed.Behind,
		}
	} else {
		info.Sync = SyncStatus{Remote: detectRemote(top)}
	}

	return RepoSnapshot{
		Info:    info,
		Changes: parsed.Changes,
	}, nil
}

// GetRepoInfo returns branch state, commit availability, and changed file count.
func GetRepoInfo(path string) (RepoInfo, error) {
	snap, err := GetRepoSnapshot(path)
	if err != nil {
		return RepoInfo{}, err
	}
	return snap.Info, nil
}

// GetWorkingChanges returns all working-tree and staged changes in a unified list.
func GetWorkingChanges(path string) ([]ChangedFile, error) {
	out, err := runGit(context.Background(), path, "status", "--porcelain=v1", "-z", "-uall")
	if err != nil {
		return nil, err
	}
	return ParseStatusPorcelainZ(out), nil
}

func isMissingHeadError(err error) bool {
	var gitErr *GitError
	if !errors.As(err, &gitErr) {
		return false
	}
	stderr := gitErr.Stderr
	return strings.Contains(stderr, "ambiguous argument 'HEAD'") ||
		strings.Contains(stderr, "bad revision 'HEAD'") ||
		strings.Contains(stderr, "unknown revision")
}

// GetWorkingFileDiff computes the diff for a file in Changes (comparing working tree + index vs HEAD).
func GetWorkingFileDiff(path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	return GetWorkingFileDiffContext(context.Background(), path, filePath, oldPath, status, ignoreWhitespace, forceLoad)
}

// GetWorkingFileDiffContext is the context-aware variant of GetWorkingFileDiff.
func GetWorkingFileDiffContext(ctx context.Context, path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	if status == "?" {
		// Verify the file is still untracked: an external git add/commit may have
		// started tracking it since the sidebar snapshot was taken.
		if _, err := runGit(ctx, path, "ls-files", "--error-unmatch", "--", filePath); err != nil {
			if ctx.Err() != nil {
				return DiffResult{}, ctx.Err()
			}
			res, err := BuildUntrackedFileDiff(path, filePath, forceLoad)
			if err != nil {
				return DiffResult{}, err
			}
			highlightDiff(ctx, &res)
			res.ImageDiff = buildWorkingImageDiff(path, filePath, oldPath, status, false, forceLoad)
			return res, nil
		}
		// File is now tracked in the index; fall through to diff against HEAD.
		status = "M"
	}

	res, err := runWorkingDiffAgainstRev(ctx, path, filePath, oldPath, status, "HEAD", true, ignoreWhitespace, forceLoad)
	if err != nil && isMissingHeadError(err) {
		return runWorkingDiffAgainstRev(ctx, path, filePath, oldPath, status, emptyTreeHash, false, ignoreWhitespace, forceLoad)
	}
	return res, err
}

// GetWorkingFileDiffWithHead computes a working-tree file diff when the caller
// already knows whether HEAD exists, avoiding a redundant `rev-parse --verify HEAD`.
func GetWorkingFileDiffWithHead(path, filePath, oldPath, status string, hasHead, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	return GetWorkingFileDiffWithHeadContext(context.Background(), path, filePath, oldPath, status, hasHead, ignoreWhitespace, forceLoad)
}

// GetWorkingFileDiffWithHeadContext is the context-aware variant of GetWorkingFileDiffWithHead.
func GetWorkingFileDiffWithHeadContext(ctx context.Context, path, filePath, oldPath, status string, hasHead, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	if status == "?" {
		res, err := BuildUntrackedFileDiff(path, filePath, forceLoad)
		if err != nil {
			return DiffResult{}, err
		}
		highlightDiff(ctx, &res)
		res.ImageDiff = buildWorkingImageDiff(path, filePath, oldPath, status, false, forceLoad)
		return res, nil
	}

	rev := emptyTreeHash
	if hasHead {
		rev = "HEAD"
	}
	return runWorkingDiffAgainstRev(ctx, path, filePath, oldPath, status, rev, hasHead, ignoreWhitespace, forceLoad)
}

func runWorkingDiffAgainstRev(ctx context.Context, path, filePath, oldPath, status, rev string, hasHead, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	args := []string{"diff", rev, "--no-color", "--unified=3"}
	// Rename detection only helps when the caller knows an old path; skip -M
	// otherwise to avoid paying for similarity analysis on every file.
	if oldPath != "" && oldPath != filePath {
		args = append(args, "-M")
	}
	if ignoreWhitespace {
		args = append(args, "-w")
	}
	args = append(args, "--")
	if oldPath != "" && oldPath != filePath {
		args = append(args, oldPath, filePath)
	} else {
		args = append(args, filePath)
	}

	var raw []byte
	var err error
	if forceLoad {
		raw, err = runGit(ctx, path, args...)
	} else {
		raw, err = runGitBounded(ctx, path, MaxDiffBytes, MaxDiffLines, args...)
	}
	if err != nil {
		return DiffResult{}, err
	}
	res := ParseUnifiedDiff(raw, filePath, oldPath, status, ignoreWhitespace, forceLoad)
	highlightDiff(ctx, &res)
	res.ImageDiff = buildWorkingImageDiff(path, filePath, oldPath, status, hasHead, forceLoad)
	return res, nil
}

// GetCommits lists commits in topological/date order with pagination and optional message grep.
func GetCommits(path string, skip, limit int, query string) ([]CommitSummary, error) {
	if limit <= 0 {
		limit = 100
	}
	if skip < 0 {
		skip = 0
	}

	args := []string{
		"log",
		"--date-order",
		fmt.Sprintf("--skip=%d", skip),
		fmt.Sprintf("-n%d", limit),
		"--format=%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%ar%x1e",
	}
	if q := strings.TrimSpace(query); q != "" {
		args = append(args, "--grep="+q, "-i", "--regexp-ignore-case")
	}

	out, err := runGit(context.Background(), path, args...)
	if err != nil {
		// Unborn HEAD has no commits; return empty slice cleanly without a separate rev-parse probe.
		var gitErr *GitError
		if errors.As(err, &gitErr) && strings.Contains(gitErr.Stderr, "does not have any commits yet") {
			return []CommitSummary{}, nil
		}
		return nil, err
	}

	commits := parseCommitLog(out)
	if len(commits) > 0 {
		if _, symErr := runGit(context.Background(), path, "symbolic-ref", "--short", "HEAD"); symErr == nil {
			unpushed := getUnpushedHashesFast(path)
			if len(unpushed) > 0 {
				for i := range commits {
					if _, ok := unpushed[commits[i].Hash]; ok {
						commits[i].Unpushed = true
					}
				}
			}
		}
		if tagsByCommit := getTagsByCommit(path); len(tagsByCommit) > 0 {
			for i := range commits {
				if tags, ok := tagsByCommit[commits[i].Hash]; ok {
					commits[i].Tags = tags
				}
			}
		}
	}
	return commits, nil
}

func parseCommitLog(out []byte) []CommitSummary {
	records := bytes.Split(out, []byte{0x1e})
	commits := make([]CommitSummary, 0, len(records))
	for _, rec := range records {
		rec = bytes.TrimSpace(rec)
		if len(rec) == 0 {
			continue
		}
		fields := strings.Split(string(rec), "\x1f")
		if len(fields) < 7 {
			continue
		}
		commits = append(commits, CommitSummary{
			Hash:         fields[0],
			ShortHash:    fields[1],
			Subject:      fields[2],
			Author:       fields[3],
			Email:        fields[4],
			DateISO:      fields[5],
			RelativeDate: fields[6],
		})
	}
	return commits
}

// GetCommitDetail returns commit metadata and changed files with +/- stats.
// It uses a single `git show` process with `--raw --numstat -z` so rename
// detection (`-M`) runs once instead of twice.
func GetCommitDetail(path, hash string) (CommitDetail, error) {
	out, err := runGit(context.Background(), path,
		"show", "--first-parent", "-m",
		"--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1e",
		"--raw", "--numstat", "--root", "-M", "-z", hash)
	if err != nil {
		return CommitDetail{}, err
	}

	// Metadata precedes the first \x1e; everything after is NUL-delimited
	// --raw / --numstat entries.
	rsIdx := bytes.IndexByte(out, 0x1e)
	if rsIdx < 0 {
		return CommitDetail{}, fmt.Errorf("unexpected commit metadata format for %s", hash)
	}
	fields := strings.Split(string(out[:rsIdx]), "\x1f")
	if len(fields) < 7 {
		return CommitDetail{}, fmt.Errorf("unexpected commit metadata format for %s", hash)
	}

	detail := CommitDetail{
		Hash:      fields[0],
		ShortHash: fields[1],
		Subject:   fields[2],
		Body:      strings.TrimSpace(fields[3]),
		Author:    fields[4],
		Email:     fields[5],
		DateISO:   fields[6],
		Tags:      getCommitTags(path, fields[0]),
		Files:     []CommitFile{},
	}

	rawFiles, stats := parseShowRawNumstatZ(out[rsIdx+1:])
	for i := range rawFiles {
		if st, ok := stats[rawFiles[i].Path]; ok {
			rawFiles[i].Additions = st.additions
			rawFiles[i].Deletions = st.deletions
			rawFiles[i].IsBinary = st.isBinary
			detail.Additions += st.additions
			detail.Deletions += st.deletions
		}
	}
	detail.Files = rawFiles
	return detail, nil
}

// GetCommitFileDiff returns the parsed diff for a single file in a commit.
func GetCommitFileDiff(path, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	return GetCommitFileDiffContext(context.Background(), path, hash, filePath, oldPath, ignoreWhitespace, forceLoad)
}

// GetCommitFileDiffContext is the context-aware variant of GetCommitFileDiff.
func GetCommitFileDiffContext(ctx context.Context, path, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	args := []string{"show", "--first-parent", "-m", "--format=", "--unified=3", "--no-color"}
	// Rename detection only helps when the caller knows an old path; skip -M
	// otherwise to avoid paying for similarity analysis on every file.
	if oldPath != "" && oldPath != filePath {
		args = append(args, "-M")
	}
	if ignoreWhitespace {
		args = append(args, "-w")
	}
	args = append(args, hash, "--")
	if oldPath != "" && oldPath != filePath {
		args = append(args, oldPath, filePath)
	} else {
		args = append(args, filePath)
	}

	var raw []byte
	var err error
	if forceLoad {
		raw, err = runGit(ctx, path, args...)
	} else {
		raw, err = runGitBounded(ctx, path, MaxDiffBytes, MaxDiffLines, args...)
	}
	if err != nil {
		return DiffResult{}, err
	}

	status := "M"
	if oldPath != "" && oldPath != filePath {
		status = "R"
	}
	res := ParseUnifiedDiff(raw, filePath, oldPath, status, ignoreWhitespace, forceLoad)
	highlightDiff(ctx, &res)
	res.ImageDiff = buildCommitImageDiff(path, hash, filePath, oldPath, forceLoad)
	return res, nil
}

type numstatEntry struct {
	additions int
	deletions int
	isBinary  bool
}

// parseShowRawNumstatZ parses the NUL-delimited tail of
// `git show --raw --numstat -M -z` (everything after the %x1e metadata
// separator). --raw entries look like ":<oldmode> <newmode> <oldsha> <newsha> <status>\0<path>\0"
// (renames/copies consume two path tokens); --numstat entries look like
// "<add>\t<del>\t<path>\0" (renames/copies have an empty third field
// followed by oldPath/newPath tokens).
func parseShowRawNumstatZ(data []byte) ([]CommitFile, map[string]numstatEntry) {
	stats := make(map[string]numstatEntry)
	files := []CommitFile{}
	if len(data) == 0 {
		return files, stats
	}

	tokens := bytes.Split(data, []byte{0})
	for i := 0; i < len(tokens); i++ {
		tok := strings.TrimLeft(string(tokens[i]), "\n")
		if tok == "" {
			continue
		}
		if strings.HasPrefix(tok, ":") {
			parts := strings.Split(tok, " ")
			statusField := parts[len(parts)-1]
			if statusField == "" {
				continue
			}
			statusCode := string(statusField[0])
			if (statusCode == "R" || statusCode == "C") && i+2 < len(tokens) {
				oldPath := string(tokens[i+1])
				newPath := string(tokens[i+2])
				files = append(files, CommitFile{
					Path:    newPath,
					OldPath: oldPath,
					Status:  statusCode,
				})
				i += 2
			} else if i+1 < len(tokens) {
				files = append(files, CommitFile{
					Path:   string(tokens[i+1]),
					Status: statusCode,
				})
				i++
			}
			continue
		}
		if strings.Contains(tok, "\t") {
			parts := strings.SplitN(tok, "\t", 3)
			if len(parts) < 3 {
				continue
			}
			entry := numstatEntry{}
			if parts[0] == "-" || parts[1] == "-" {
				entry.isBinary = true
			} else {
				entry.additions, _ = strconv.Atoi(parts[0])
				entry.deletions, _ = strconv.Atoi(parts[1])
			}
			path := parts[2]
			// For renames/copies under -z, parts[2] is empty and the next two tokens are oldPath and newPath.
			if path == "" && i+2 < len(tokens) {
				path = string(tokens[i+2])
				i += 2
			}
			if path != "" {
				stats[path] = entry
			}
		}
	}
	return files, stats
}
