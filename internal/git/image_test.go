package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Minimal valid 1x1 transparent PNG bytes.
var testPNGv1 = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
	0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
	0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
}

// Slightly different PNG payload for modified image testing.
var testPNGv2 = append(append([]byte(nil), testPNGv1...), 0x00, 0x01, 0x02, 0x03)

func TestImageDiffWorkingAndCommit(t *testing.T) {
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=Test",
			"GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=Test",
			"GIT_COMMITTER_EMAIL=test@example.com",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}

	run("init")

	// 1. Untracked PNG
	if err := os.WriteFile(filepath.Join(dir, "logo.png"), testPNGv1, 0o644); err != nil {
		t.Fatal(err)
	}
	untrackedDiff, err := GetWorkingFileDiff(dir, "logo.png", "", "?", false, false)
	if err != nil {
		t.Fatalf("untracked PNG diff failed: %v", err)
	}
	if !untrackedDiff.IsBinary {
		t.Fatalf("expected IsBinary=true for untracked PNG")
	}
	if untrackedDiff.ImageDiff == nil || untrackedDiff.ImageDiff.Old != nil || untrackedDiff.ImageDiff.New == nil {
		t.Fatalf("expected only New image blob for untracked PNG, got %+v", untrackedDiff.ImageDiff)
	}
	if !strings.HasPrefix(untrackedDiff.ImageDiff.New.DataURL, "data:image/png;base64,") {
		t.Fatalf("unexpected dataURL prefix: %q", untrackedDiff.ImageDiff.New.DataURL)
	}
	if untrackedDiff.ImageDiff.New.ByteSize != len(testPNGv1) {
		t.Fatalf("byteSize = %d, want %d", untrackedDiff.ImageDiff.New.ByteSize, len(testPNGv1))
	}

	// Commit v1 (root commit)
	run("add", "logo.png")
	run("commit", "-m", "add logo")

	// 2. Modified PNG in working tree
	if err := os.WriteFile(filepath.Join(dir, "logo.png"), testPNGv2, 0o644); err != nil {
		t.Fatal(err)
	}
	modDiff, err := GetWorkingFileDiff(dir, "logo.png", "", "M", false, false)
	if err != nil {
		t.Fatalf("modified PNG diff failed: %v", err)
	}
	if modDiff.ImageDiff == nil || modDiff.ImageDiff.Old == nil || modDiff.ImageDiff.New == nil {
		t.Fatalf("expected both Old and New image blobs, got %+v", modDiff.ImageDiff)
	}
	if modDiff.ImageDiff.Old.DataURL == modDiff.ImageDiff.New.DataURL {
		t.Fatalf("expected Old and New dataURLs to differ")
	}

	// Commit v2
	run("add", "logo.png")
	run("commit", "-m", "update logo")

	commits, err := GetCommits(dir, 0, 10, "")
	if err != nil || len(commits) != 2 {
		t.Fatalf("expected 2 commits, got %d (err=%v)", len(commits), err)
	}

	// 3. Commit diff for root commit (Old == nil, New != nil)
	rootDiff, err := GetCommitFileDiff(dir, commits[1].Hash, "logo.png", "", false, false)
	if err != nil {
		t.Fatalf("root commit PNG diff failed: %v", err)
	}
	if rootDiff.ImageDiff == nil || rootDiff.ImageDiff.Old != nil || rootDiff.ImageDiff.New == nil {
		t.Fatalf("expected only New blob in root commit, got %+v", rootDiff.ImageDiff)
	}

	// 4. Commit diff for second commit (Old != nil, New != nil)
	secondDiff, err := GetCommitFileDiff(dir, commits[0].Hash, "logo.png", "", false, false)
	if err != nil {
		t.Fatalf("second commit PNG diff failed: %v", err)
	}
	if secondDiff.ImageDiff == nil || secondDiff.ImageDiff.Old == nil || secondDiff.ImageDiff.New == nil {
		t.Fatalf("expected Old and New blobs in second commit, got %+v", secondDiff.ImageDiff)
	}

	// 5. Deleted PNG in working tree (Old != nil, New == nil)
	if err := os.Remove(filepath.Join(dir, "logo.png")); err != nil {
		t.Fatal(err)
	}
	delDiff, err := GetWorkingFileDiff(dir, "logo.png", "", "D", false, false)
	if err != nil {
		t.Fatalf("deleted PNG diff failed: %v", err)
	}
	if delDiff.ImageDiff == nil || delDiff.ImageDiff.Old == nil || delDiff.ImageDiff.New != nil {
		t.Fatalf("expected only Old blob for deleted PNG, got %+v", delDiff.ImageDiff)
	}

	// 6. Untracked SVG has both text hunks and ImageDiff preview
	svgContent := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>`)
	if err := os.WriteFile(filepath.Join(dir, "icon.svg"), svgContent, 0o644); err != nil {
		t.Fatal(err)
	}
	svgDiff, err := GetWorkingFileDiff(dir, "icon.svg", "", "?", false, false)
	if err != nil {
		t.Fatalf("untracked SVG diff failed: %v", err)
	}
	if svgDiff.IsBinary {
		t.Fatalf("expected IsBinary=false for SVG")
	}
	if svgDiff.ImageDiff == nil || svgDiff.ImageDiff.New == nil || svgDiff.ImageDiff.New.MimeType != "image/svg+xml" {
		t.Fatalf("expected image/svg+xml ImageDiff for SVG, got %+v", svgDiff.ImageDiff)
	}

	// 7. Non-image binary (.bin) should NOT have ImageDiff
	if err := os.WriteFile(filepath.Join(dir, "raw.bin"), []byte{0x00, 0x01, 0x02}, 0o644); err != nil {
		t.Fatal(err)
	}
	binDiff, err := GetWorkingFileDiff(dir, "raw.bin", "", "?", false, false)
	if err != nil {
		t.Fatalf("untracked bin diff failed: %v", err)
	}
	if !binDiff.IsBinary || binDiff.ImageDiff != nil {
		t.Fatalf("expected IsBinary=true and ImageDiff=nil for .bin, got %+v", binDiff)
	}
}
