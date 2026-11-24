package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

const emptyTreeHash = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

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

// GetRepoInfo returns branch state, commit availability, and changed file count.
func GetRepoInfo(path string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}

	info := RepoInfo{
		Path: top,
		Name: filepath.Base(top),
	}

	hasCommits := true
	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "HEAD"); err != nil {
		hasCommits = false
	}
	info.HasCommits = hasCommits

	branchOut, err := runGit(context.Background(), top, "symbolic-ref", "--short", "HEAD")
	if err == nil {
		info.Branch = strings.TrimSpace(string(branchOut))
	} else if hasCommits {
		headOut, headErr := runGit(context.Background(), top, "rev-parse", "--short", "HEAD")
		if headErr != nil {
			return RepoInfo{}, headErr
		}
		info.Branch = "HEAD detached at " + strings.TrimSpace(string(headOut))
		info.IsDetached = true
	} else {
		info.Branch = "HEAD (unborn)"
	}

	changes, err := GetWorkingChanges(top)
	if err != nil {
		return RepoInfo{}, err
	}
	info.ChangedCount = len(changes)
	info.Sync = GetSyncStatus(top, hasCommits, info.IsDetached)
	return info, nil
}

// GetWorkingChanges returns all working-tree and staged changes in a unified list.
func GetWorkingChanges(path string) ([]ChangedFile, error) {
	out, err := runGit(context.Background(), path, "status", "--porcelain=v1", "-z", "-uall")
	if err != nil {
		return nil, err
	}
	return ParseStatusPorcelainZ(out), nil
}

// GetWorkingFileDiff computes the diff for a file in Changes (comparing working tree + index vs HEAD).
func GetWorkingFileDiff(path, filePath, oldPath, status string, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	if status == "?" {
		return BuildUntrackedFileDiff(path, filePath, forceLoad)
	}

	hasHead := true
	if _, err := runGit(context.Background(), path, "rev-parse", "--verify", "HEAD"); err != nil {
		hasHead = false
	}

	args := []string{"diff"}
	if hasHead {
		args = append(args, "HEAD")
	} else {
		args = append(args, emptyTreeHash)
	}
	args = append(args, "--no-color", "--unified=3", "-M")
	if ignoreWhitespace {
		args = append(args, "-w")
	}
	args = append(args, "--")
	if oldPath != "" && oldPath != filePath {
		args = append(args, oldPath, filePath)
	} else {
		args = append(args, filePath)
	}

	raw, err := runGit(context.Background(), path, args...)
	if err != nil {
		return DiffResult{}, err
	}
	return ParseUnifiedDiff(raw, filePath, oldPath, status, forceLoad), nil
}

// GetCommits lists commits in topological/date order with pagination and optional message grep.
func GetCommits(path string, skip, limit int, query string) ([]CommitSummary, error) {
	if limit <= 0 {
		limit = 100
	}
	if skip < 0 {
		skip = 0
	}

	// Unborn HEAD has no commits; return empty slice cleanly.
	if _, err := runGit(context.Background(), path, "rev-parse", "--verify", "HEAD"); err != nil {
		return []CommitSummary{}, nil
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
		return nil, err
	}

	commits := parseCommitLog(out)
	if len(commits) > 0 {
		isDetached := false
		if _, symErr := runGit(context.Background(), path, "symbolic-ref", "--short", "HEAD"); symErr != nil {
			isDetached = true
		}
		sync := GetSyncStatus(path, true, isDetached)
		unpushed := getUnpushedHashes(path, sync)
		if len(unpushed) > 0 {
			for i := range commits {
				if _, ok := unpushed[commits[i].Hash]; ok {
					commits[i].Unpushed = true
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
func GetCommitDetail(path, hash string) (CommitDetail, error) {
	metaOut, err := runGit(context.Background(), path,
		"show", "--no-patch", "--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI", hash)
	if err != nil {
		return CommitDetail{}, err
	}

	fields := strings.Split(strings.TrimSuffix(string(metaOut), "\n"), "\x1f")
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
		Files:     []CommitFile{},
	}

	nameStatusOut, err := runGit(context.Background(), path,
		"diff-tree", "--no-commit-id", "--name-status", "-r", "-m", "--first-parent", "--root", "-M", "-z", hash)
	if err != nil {
		return CommitDetail{}, err
	}

	numstatOut, err := runGit(context.Background(), path,
		"diff-tree", "--no-commit-id", "--numstat", "-r", "-m", "--first-parent", "--root", "-M", "-z", hash)
	if err != nil {
		return CommitDetail{}, err
	}

	stats := parseNumstatZ(numstatOut)
	files := parseNameStatusZ(nameStatusOut)
	for i := range files {
		if st, ok := stats[files[i].Path]; ok {
			files[i].Additions = st.additions
			files[i].Deletions = st.deletions
			files[i].IsBinary = st.isBinary
			detail.Additions += st.additions
			detail.Deletions += st.deletions
		}
	}
	detail.Files = files
	return detail, nil
}

// GetCommitFileDiff returns the parsed diff for a single file in a commit.
func GetCommitFileDiff(path, hash, filePath, oldPath string, ignoreWhitespace, forceLoad bool) (DiffResult, error) {
	args := []string{"show", "--first-parent", "-m", "--format=", "--unified=3", "--no-color", "-M"}
	if ignoreWhitespace {
		args = append(args, "-w")
	}
	args = append(args, hash, "--")
	if oldPath != "" && oldPath != filePath {
		args = append(args, oldPath, filePath)
	} else {
		args = append(args, filePath)
	}

	raw, err := runGit(context.Background(), path, args...)
	if err != nil {
		return DiffResult{}, err
	}

	status := "M"
	if oldPath != "" && oldPath != filePath {
		status = "R"
	}
	return ParseUnifiedDiff(raw, filePath, oldPath, status, forceLoad), nil
}

type numstatEntry struct {
	additions int
	deletions int
	isBinary  bool
}

func parseNumstatZ(data []byte) map[string]numstatEntry {
	res := make(map[string]numstatEntry)
	if len(data) == 0 {
		return res
	}

	tokens := bytes.Split(data, []byte{0})
	for i := 0; i < len(tokens); i++ {
		tok := string(tokens[i])
		if tok == "" {
			continue
		}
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
			res[path] = entry
		}
	}
	return res
}

func parseNameStatusZ(data []byte) []CommitFile {
	if len(data) == 0 {
		return []CommitFile{}
	}

	tokens := bytes.Split(data, []byte{0})
	files := make([]CommitFile, 0, len(tokens)/2)
	for i := 0; i < len(tokens); i++ {
		statusTok := string(tokens[i])
		if statusTok == "" {
			continue
		}
		statusCode := string(statusTok[0])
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
			path := string(tokens[i+1])
			files = append(files, CommitFile{
				Path:   path,
				Status: statusCode,
			})
			i++
		}
	}
	return files
}
