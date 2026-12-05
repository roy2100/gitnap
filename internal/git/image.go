package git

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// MaxImagePreviewBytes caps per-side image size loaded automatically into IPC JSON
// unless forceLoad is explicitly requested.
const MaxImagePreviewBytes = 10 * 1024 * 1024 // 10 MiB

var imageMimeByExt = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".svg":  "image/svg+xml",
	".ico":  "image/x-icon",
	".bmp":  "image/bmp",
	".avif": "image/avif",
}

// imageMimeType returns the MIME type for previewable image extensions, or "" if unsupported.
func imageMimeType(filePath string) string {
	ext := strings.ToLower(filepath.Ext(filePath))
	return imageMimeByExt[ext]
}

func isPreviewableImage(filePath, oldPath string) bool {
	return imageMimeType(filePath) != "" || (oldPath != "" && imageMimeType(oldPath) != "")
}

func buildImageBlob(data []byte, mimeType string) *ImageBlob {
	if len(data) == 0 || mimeType == "" {
		return nil
	}
	encoded := base64.StdEncoding.EncodeToString(data)
	return &ImageBlob{
		DataURL:  "data:" + mimeType + ";base64," + encoded,
		MimeType: mimeType,
		ByteSize: len(data),
	}
}

// readGitObjectImage reads a blob at `<rev>:<gitPath>` via `git cat-file`, respecting
// MaxImagePreviewBytes unless forceLoad is true.
func readGitObjectImage(repoPath, rev, gitPath string, forceLoad bool) (*ImageBlob, bool) {
	mime := imageMimeType(gitPath)
	if mime == "" {
		return nil, false
	}

	spec := rev + ":" + gitPath
	if !forceLoad {
		sizeOut, err := runGit(context.Background(), repoPath, "cat-file", "-s", spec)
		if err != nil {
			return nil, false
		}
		size, err := strconv.ParseInt(strings.TrimSpace(string(sizeOut)), 10, 64)
		if err != nil {
			return nil, false
		}
		if size > MaxImagePreviewBytes {
			return nil, true
		}
	}

	data, err := runGit(context.Background(), repoPath, "cat-file", "blob", spec)
	if err != nil {
		return nil, false
	}
	return buildImageBlob(data, mime), false
}

// readWorkingTreeImage reads an image file directly from the working tree.
func readWorkingTreeImage(repoPath, relPath string, forceLoad bool) (*ImageBlob, bool) {
	mime := imageMimeType(relPath)
	if mime == "" {
		return nil, false
	}

	fullPath := filepath.Join(repoPath, filepath.FromSlash(relPath))
	info, err := os.Stat(fullPath)
	if err != nil || info.IsDir() {
		return nil, false
	}
	if !forceLoad && info.Size() > MaxImagePreviewBytes {
		return nil, true
	}
	data, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, false
	}
	return buildImageBlob(data, mime), false
}

func buildWorkingImageDiff(repoPath, filePath, oldPath, status string, hasHead, forceLoad bool) *ImageDiff {
	if !isPreviewableImage(filePath, oldPath) {
		return nil
	}

	var oldBlob, newBlob *ImageBlob
	var tooLarge bool

	if hasHead && status != "?" && status != "A" {
		oldTarget := filePath
		if oldPath != "" {
			oldTarget = oldPath
		}
		var oldTooLarge bool
		oldBlob, oldTooLarge = readGitObjectImage(repoPath, "HEAD", oldTarget, forceLoad)
		if oldTooLarge {
			tooLarge = true
		}
	}

	if status != "D" {
		var newTooLarge bool
		newBlob, newTooLarge = readWorkingTreeImage(repoPath, filePath, forceLoad)
		if newTooLarge {
			tooLarge = true
		}
	}

	if tooLarge {
		return &ImageDiff{
			TooLarge: true,
			MaxBytes: MaxImagePreviewBytes,
		}
	}
	if oldBlob == nil && newBlob == nil {
		return nil
	}
	return &ImageDiff{
		Old: oldBlob,
		New: newBlob,
	}
}

func buildCommitImageDiff(repoPath, hash, filePath, oldPath string, forceLoad bool) *ImageDiff {
	if !isPreviewableImage(filePath, oldPath) {
		return nil
	}

	var oldBlob, newBlob *ImageBlob
	var tooLarge bool

	// First-parent matches `git show --first-parent -m` used in GetCommitFileDiff.
	if _, err := runGit(context.Background(), repoPath, "rev-parse", "--verify", hash+"^"); err == nil {
		oldTarget := filePath
		if oldPath != "" {
			oldTarget = oldPath
		}
		var oldTooLarge bool
		oldBlob, oldTooLarge = readGitObjectImage(repoPath, hash+"^", oldTarget, forceLoad)
		if oldTooLarge {
			tooLarge = true
		}
	}

	var newTooLarge bool
	newBlob, newTooLarge = readGitObjectImage(repoPath, hash, filePath, forceLoad)
	if newTooLarge {
		tooLarge = true
	}

	if tooLarge {
		return &ImageDiff{
			TooLarge: true,
			MaxBytes: MaxImagePreviewBytes,
		}
	}
	if oldBlob == nil && newBlob == nil {
		return nil
	}
	return &ImageDiff{
		Old: oldBlob,
		New: newBlob,
	}
}
