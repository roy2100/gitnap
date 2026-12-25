package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestOpenExternalCommands(t *testing.T) {
	repoDir := t.TempDir()

	var recordedArgs [][]string
	origRun := runOpenCommand
	runOpenCommand = func(args ...string) error {
		copied := append([]string(nil), args...)
		recordedArgs = append(recordedArgs, copied)
		return nil
	}
	t.Cleanup(func() {
		runOpenCommand = origRun
	})

	origResolveRemote := resolveRemoteWebURL
	resolveRemoteWebURL = func(dir string) (string, error) {
		if dir != repoDir {
			t.Fatalf("resolveRemoteWebURL got %q, want %q", dir, repoDir)
		}
		return "https://github.com/acme/gitnap", nil
	}
	t.Cleanup(func() {
		resolveRemoteWebURL = origResolveRemote
	})

	if err := openInTerminal(repoDir); err != nil {
		t.Fatalf("openInTerminal failed: %v", err)
	}
	if err := showInFinder(repoDir); err != nil {
		t.Fatalf("showInFinder failed: %v", err)
	}
	if err := openInVSCode(repoDir); err != nil {
		t.Fatalf("openInVSCode failed: %v", err)
	}
	if err := openInRemote(repoDir); err != nil {
		t.Fatalf("openInRemote failed: %v", err)
	}

	want := [][]string{
		{"-a", "Terminal", repoDir},
		{repoDir},
		{"-a", "Visual Studio Code", repoDir},
		{"https://github.com/acme/gitnap"},
	}
	if !reflect.DeepEqual(recordedArgs, want) {
		t.Fatalf("recorded open args = %v, want %v", recordedArgs, want)
	}
}

func TestOpenExternalValidation(t *testing.T) {
	called := false
	origRun := runOpenCommand
	runOpenCommand = func(args ...string) error {
		called = true
		return nil
	}
	t.Cleanup(func() {
		runOpenCommand = origRun
	})

	filePath := filepath.Join(t.TempDir(), "file.txt")
	if err := os.WriteFile(filePath, []byte("hello"), 0o644); err != nil {
		t.Fatalf("create temp file: %v", err)
	}
	missingDir := filepath.Join(t.TempDir(), "does-not-exist")

	for _, fn := range []func(string) error{openInTerminal, showInFinder, openInVSCode, openInRemote} {
		for _, invalid := range []string{"", "   ", missingDir, filePath} {
			if err := fn(invalid); err == nil {
				t.Fatalf("expected error for path %q", invalid)
			}
		}
	}

	if called {
		t.Fatalf("expected runOpenCommand not to be called for invalid paths")
	}
}
