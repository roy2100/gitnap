package git

import (
	"os/exec"
	"testing"
)

func TestParseRemoteWebURL(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    string
		wantErr bool
	}{
		{
			name:  "github https with .git",
			input: "https://github.com/owner/repo.git",
			want:  "https://github.com/owner/repo",
		},
		{
			name:  "github https without .git and trailing slash",
			input: "https://github.com/owner/repo/",
			want:  "https://github.com/owner/repo",
		},
		{
			name:  "https with embedded token stripped",
			input: "https://oauth2:ghp_secret@github.com/owner/repo.git",
			want:  "https://github.com/owner/repo",
		},
		{
			name:  "http self-hosted with port preserved",
			input: "http://git.internal.local:3000/team/gitnap.git",
			want:  "http://git.internal.local:3000/team/gitnap",
		},
		{
			name:  "github scp-like ssh",
			input: "git@github.com:owner/repo.git",
			want:  "https://github.com/owner/repo",
		},
		{
			name:  "gitlab nested subgroup scp-like ssh",
			input: "git@gitlab.com:group/subgroup/repo.git",
			want:  "https://gitlab.com/group/subgroup/repo",
		},
		{
			name:  "ssh scheme with custom port",
			input: "ssh://git@gitlab.example.com:2222/group/repo.git",
			want:  "https://gitlab.example.com/group/repo",
		},
		{
			name:  "git protocol",
			input: "git://github.com/owner/repo.git",
			want:  "https://github.com/owner/repo",
		},
		{
			name:  "azure devops scp-like ssh",
			input: "git@ssh.dev.azure.com:v3/myorg/myproj/myrepo",
			want:  "https://dev.azure.com/myorg/myproj/_git/myrepo",
		},
		{
			name:  "azure devops ssh scheme",
			input: "ssh://git@ssh.dev.azure.com/v3/myorg/myproj/myrepo.git",
			want:  "https://dev.azure.com/myorg/myproj/_git/myrepo",
		},
		{
			name:    "empty",
			input:   "   ",
			wantErr: true,
		},
		{
			name:    "local absolute path",
			input:   "/Users/dev/repos/bare.git",
			wantErr: true,
		},
		{
			name:    "file scheme",
			input:   "file:///Users/dev/repos/bare.git",
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ParseRemoteWebURL(tc.input)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("ParseRemoteWebURL(%q) = %q, want error", tc.input, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("ParseRemoteWebURL(%q) unexpected error: %v", tc.input, err)
			}
			if got != tc.want {
				t.Fatalf("ParseRemoteWebURL(%q) = %q, want %q", tc.input, got, tc.want)
			}
		})
	}
}

func TestGetRemoteWebURL(t *testing.T) {
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}

	run("init")

	if _, err := GetRemoteWebURL(dir); err == nil {
		t.Fatal("expected error when no remote is configured")
	}

	run("remote", "add", "upstream", "git@gitlab.com:acme/sub/tool.git")
	got, err := GetRemoteWebURL(dir)
	if err != nil {
		t.Fatalf("GetRemoteWebURL fallback remote failed: %v", err)
	}
	if got != "https://gitlab.com/acme/sub/tool" {
		t.Fatalf("got %q, want %q", got, "https://gitlab.com/acme/sub/tool")
	}

	run("remote", "add", "origin", "git@github.com:acme/tool.git")
	got, err = GetRemoteWebURL(dir)
	if err != nil {
		t.Fatalf("GetRemoteWebURL origin remote failed: %v", err)
	}
	if got != "https://github.com/acme/tool" {
		t.Fatalf("got %q, want %q", got, "https://github.com/acme/tool")
	}
}
