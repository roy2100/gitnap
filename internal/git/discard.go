package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// removeUntrackedFile moves an untracked file to macOS Trash when `/usr/bin/trash`
// is available, falling back to os.RemoveAll otherwise. Overridable in tests.
var removeUntrackedFile = func(absPath string) error {
	if _, err := os.Lstat(absPath); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if trashBin, err := exec.LookPath("trash"); err == nil {
		if err := exec.Command(trashBin, absPath).Run(); err == nil {
			return nil
		}
	}
	return os.RemoveAll(absPath)
}

func resolveRepoFilePath(repoRoot, relPath string) (string, error) {
	cleaned := strings.TrimSpace(relPath)
	if cleaned == "" {
		return "", errors.New("file path cannot be empty")
	}
	if filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("file path must be relative: %q", relPath)
	}
	abs := filepath.Join(repoRoot, filepath.FromSlash(cleaned))
	rel, err := filepath.Rel(repoRoot, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("file path escapes repository root: %q", relPath)
	}
	return abs, nil
}

// DiscardChanges reverts working-tree and staged modifications for the specified
// files, moving untracked/newly-added files safely to Trash.
func DiscardChanges(path string, targets []DiscardTarget) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}
	if len(targets) == 0 {
		return RepoInfo{}, errors.New("no files specified to discard")
	}

	hasHead := true
	if _, err := runGit(context.Background(), top, "rev-parse", "--verify", "HEAD"); err != nil {
		hasHead = false
	}

	var untrackedToTrash []string
	var addedToReset []string
	var addedToTrash []string
	var trackedToCheckout []string
	var renamedTargets []DiscardTarget

	for _, t := range targets {
		if strings.TrimSpace(t.Path) == "" {
			continue
		}
		absPath, err := resolveRepoFilePath(top, t.Path)
		if err != nil {
			return RepoInfo{}, err
		}

		switch t.Status {
		case "?":
			untrackedToTrash = append(untrackedToTrash, absPath)
		case "A":
			addedToReset = append(addedToReset, t.Path)
			addedToTrash = append(addedToTrash, absPath)
		case "R":
			if t.OldPath != "" && t.OldPath != t.Path {
				if _, err := resolveRepoFilePath(top, t.OldPath); err != nil {
					return RepoInfo{}, err
				}
				renamedTargets = append(renamedTargets, t)
			} else {
				trackedToCheckout = append(trackedToCheckout, t.Path)
			}
		default:
			if !hasHead {
				addedToReset = append(addedToReset, t.Path)
				addedToTrash = append(addedToTrash, absPath)
			} else {
				trackedToCheckout = append(trackedToCheckout, t.Path)
			}
		}
	}

	if len(addedToReset) > 0 {
		if hasHead {
			args := append([]string{"reset", "-q", "HEAD", "--"}, addedToReset...)
			if _, err := runGit(context.Background(), top, args...); err != nil {
				return RepoInfo{}, err
			}
		} else {
			args := append([]string{"rm", "--cached", "-f", "--"}, addedToReset...)
			if _, err := runGit(context.Background(), top, args...); err != nil {
				return RepoInfo{}, err
			}
		}
	}

	for _, rt := range renamedTargets {
		if hasHead {
			if _, err := runGit(context.Background(), top, "reset", "-q", "HEAD", "--", rt.OldPath, rt.Path); err != nil {
				return RepoInfo{}, err
			}
			if _, err := runGit(context.Background(), top, "checkout", "HEAD", "--", rt.OldPath); err != nil {
				return RepoInfo{}, err
			}
		}
		absNew, err := resolveRepoFilePath(top, rt.Path)
		if err == nil {
			if err := removeUntrackedFile(absNew); err != nil {
				return RepoInfo{}, err
			}
		}
	}

	if len(trackedToCheckout) > 0 {
		args := append([]string{"checkout", "HEAD", "--"}, trackedToCheckout...)
		if _, err := runGit(context.Background(), top, args...); err != nil {
			return RepoInfo{}, err
		}
	}

	for _, abs := range append(untrackedToTrash, addedToTrash...) {
		if err := removeUntrackedFile(abs); err != nil {
			return RepoInfo{}, err
		}
	}

	return GetRepoInfo(top)
}

// IgnoreFile appends filePath to the repository's root .gitignore if not already present.
func IgnoreFile(path, filePath string) (RepoInfo, error) {
	top, err := ValidateRepo(path)
	if err != nil {
		return RepoInfo{}, err
	}
	if _, err := resolveRepoFilePath(top, filePath); err != nil {
		return RepoInfo{}, err
	}

	entry := filepath.ToSlash(strings.TrimSpace(filePath))
	gitignorePath := filepath.Join(top, ".gitignore")

	var existing []byte
	if data, err := os.ReadFile(gitignorePath); err == nil {
		existing = data
		for _, line := range strings.Split(string(data), "\n") {
			if strings.TrimSpace(line) == entry {
				return GetRepoInfo(top)
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return RepoInfo{}, err
	}

	var b strings.Builder
	b.Write(existing)
	if len(existing) > 0 && existing[len(existing)-1] != '\n' {
		b.WriteByte('\n')
	}
	b.WriteString(entry)
	b.WriteByte('\n')

	if err := os.WriteFile(gitignorePath, []byte(b.String()), 0o644); err != nil {
		return RepoInfo{}, err
	}
	return GetRepoInfo(top)
}
