package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"

	"gitnap/internal/store"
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

func TestBuildApplicationMenu(t *testing.T) {
	app := application.New(application.Options{Name: "GitNap"})
	s := store.NewStore(filepath.Join(t.TempDir(), "config.json"))
	menu, syncEnabled := buildApplicationMenu(app, s)

	repoItem := menu.FindByLabel("Repository")
	if repoItem == nil {
		t.Fatal("expected Repository submenu in application menu")
	}
	if !repoItem.IsSubmenu() {
		t.Fatal("expected Repository item to be a submenu")
	}

	sub := repoItem.GetSubmenu()
	if sub == nil {
		t.Fatal("expected non-nil Repository submenu")
	}

	expected := []struct {
		label       string
		accelerator string
	}{
		{label: "Open in Terminal", accelerator: "Ctrl+`"},
		{label: "Show in Finder", accelerator: "Cmd+Shift+F"},
		{label: "Open in Visual Studio Code", accelerator: "Cmd+Shift+A"},
		{label: "Open in Remote", accelerator: "Cmd+Shift+O"},
	}

	for i, want := range expected {
		item := sub.ItemAt(i)
		if item == nil {
			t.Fatalf("missing menu item at index %d (%s)", i, want.label)
		}
		if item.Label() != want.label {
			t.Fatalf("item %d label = %q, want %q", i, item.Label(), want.label)
		}
		if item.GetAccelerator() != want.accelerator {
			t.Fatalf("item %q accelerator = %q, want %q", want.label, item.GetAccelerator(), want.accelerator)
		}
	}

	syncEnabled(false)
	for i, want := range expected {
		if item := sub.ItemAt(i); item.Enabled() {
			t.Fatalf("expected %q to be disabled after syncEnabled(false)", want.label)
		}
	}

	syncEnabled(true)
	for i, want := range expected {
		if item := sub.ItemAt(i); !item.Enabled() {
			t.Fatalf("expected %q to be enabled after syncEnabled(true)", want.label)
		}
	}
}
