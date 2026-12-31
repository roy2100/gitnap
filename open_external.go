package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"gitnap/internal/git"
)

var resolveRemoteWebURL = git.GetRemoteWebURL

var runOpenCommand = func(args ...string) error {
	out, err := exec.Command("open", args...).CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg != "" {
			return fmt.Errorf("%w: %s", err, msg)
		}
		return err
	}
	return nil
}

func validateRepoDirectory(repoPath string) (string, error) {
	trimmed := strings.TrimSpace(repoPath)
	if trimmed == "" {
		return "", fmt.Errorf("no active repository selected")
	}

	cleanPath := filepath.Clean(trimmed)
	info, err := os.Stat(cleanPath)
	if err != nil {
		return "", fmt.Errorf("repository directory is unavailable: %w", err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("repository path is not a directory: %s", cleanPath)
	}
	return cleanPath, nil
}

func openInTerminal(repoPath string) error {
	dir, err := validateRepoDirectory(repoPath)
	if err != nil {
		return err
	}
	return runOpenCommand("-a", "Terminal", dir)
}

func showInFinder(repoPath string) error {
	dir, err := validateRepoDirectory(repoPath)
	if err != nil {
		return err
	}
	return runOpenCommand(dir)
}

func openInVSCode(repoPath string) error {
	dir, err := validateRepoDirectory(repoPath)
	if err != nil {
		return err
	}
	return runOpenCommand("-a", "Visual Studio Code", dir)
}

func openInRemote(repoPath string) error {
	dir, err := validateRepoDirectory(repoPath)
	if err != nil {
		return err
	}
	remoteURL, err := resolveRemoteWebURL(dir)
	if err != nil {
		return err
	}
	return runOpenCommand(remoteURL)
}

func resolveRepoFile(repoPath, filePath string) (string, error) {
	dir, err := validateRepoDirectory(repoPath)
	if err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" {
		return "", fmt.Errorf("file path cannot be empty")
	}
	abs := filepath.Join(dir, filepath.FromSlash(trimmed))
	rel, err := filepath.Rel(dir, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("file path escapes repository root: %s", filePath)
	}
	if _, err := os.Lstat(abs); err != nil {
		return "", fmt.Errorf("file does not exist: %w", err)
	}
	return abs, nil
}

func revealFileInFinder(repoPath, filePath string) error {
	abs, err := resolveRepoFile(repoPath, filePath)
	if err != nil {
		return err
	}
	return runOpenCommand("-R", abs)
}

func openFileInVSCode(repoPath, filePath string) error {
	abs, err := resolveRepoFile(repoPath, filePath)
	if err != nil {
		return err
	}
	return runOpenCommand("-a", "Visual Studio Code", abs)
}
