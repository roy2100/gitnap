package git

import (
	"context"
	"fmt"
	"net/url"
	"strings"
)

// GetRemoteWebURL resolves the active repository's remote URL and normalizes it
// into an HTTP(S) URL suitable for opening in a web browser.
// It prefers the current branch's upstream remote, falling back to origin or
// the first configured remote.
func GetRemoteWebURL(repoPath string) (string, error) {
	top, err := resolveRepoRoot(repoPath)
	if err != nil {
		return "", err
	}

	remote := resolveActiveRemote(top)
	if remote == "" {
		return "", fmt.Errorf("no remote configured for this repository")
	}

	out, err := runGit(context.Background(), top, "remote", "get-url", remote)
	if err != nil {
		return "", fmt.Errorf("failed to read remote %q URL: %w", remote, err)
	}

	rawURL := strings.TrimSpace(string(out))
	return ParseRemoteWebURL(rawURL)
}

func resolveActiveRemote(top string) string {
	if upOut, err := runGit(context.Background(), top, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"); err == nil {
		upstream := strings.TrimSpace(string(upOut))
		if parts := strings.SplitN(upstream, "/", 2); len(parts) == 2 && parts[0] != "" {
			return parts[0]
		}
	}
	return detectRemote(top)
}

// ParseRemoteWebURL converts a Git remote URL (HTTPS, HTTP, SSH, SCP-like, or git://)
// into a clean browser-openable HTTP(S) URL without embedded credentials or trailing .git.
func ParseRemoteWebURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("remote URL is empty")
	}

	// Standard URL with scheme (https://, http://, ssh://, git://, etc.)
	if strings.Contains(trimmed, "://") {
		u, err := url.Parse(trimmed)
		if err != nil {
			return "", fmt.Errorf("invalid remote URL %q: %w", trimmed, err)
		}

		scheme := strings.ToLower(u.Scheme)
		switch scheme {
		case "http", "https":
			if u.Host == "" {
				return "", fmt.Errorf("remote URL %q is missing a host", trimmed)
			}
			u.User = nil
			u.Path = cleanRemotePath(u.Path)
			u.RawQuery = ""
			u.Fragment = ""
			return u.String(), nil

		case "ssh", "git":
			host := u.Hostname()
			if host == "" {
				return "", fmt.Errorf("remote URL %q is missing a host", trimmed)
			}
			return buildHTTPSRemoteURL(host, u.Path), nil

		default:
			return "", fmt.Errorf("remote URL %q cannot be opened in a browser", trimmed)
		}
	}

	// SCP-like SSH syntax: [user@]host:path/to/repo[.git]
	// Reject local filesystem paths (which contain '/' before ':').
	colonIdx := strings.IndexByte(trimmed, ':')
	if colonIdx > 0 {
		hostPart := trimmed[:colonIdx]
		pathPart := trimmed[colonIdx+1:]
		if !strings.Contains(hostPart, "/") && !strings.Contains(hostPart, "\\") && pathPart != "" {
			host := hostPart
			if atIdx := strings.LastIndexByte(hostPart, '@'); atIdx >= 0 {
				host = hostPart[atIdx+1:]
			}
			host = strings.TrimSpace(host)
			if host == "" {
				return "", fmt.Errorf("remote URL %q is missing a host", trimmed)
			}
			return buildHTTPSRemoteURL(host, pathPart), nil
		}
	}

	return "", fmt.Errorf("remote URL %q cannot be opened in a browser", trimmed)
}

func buildHTTPSRemoteURL(host, rawPath string) string {
	cleaned := strings.TrimPrefix(cleanRemotePath(rawPath), "/")

	// Azure DevOps SSH: git@ssh.dev.azure.com:v3/org/project/repo -> https://dev.azure.com/org/project/_git/repo
	if strings.EqualFold(host, "ssh.dev.azure.com") {
		if rest, ok := strings.CutPrefix(cleaned, "v3/"); ok {
			parts := strings.Split(rest, "/")
			if len(parts) == 3 {
				return fmt.Sprintf("https://dev.azure.com/%s/%s/_git/%s", parts[0], parts[1], parts[2])
			}
		}
	}

	if cleaned == "" {
		return "https://" + host
	}
	return "https://" + host + "/" + cleaned
}

func cleanRemotePath(p string) string {
	p = strings.TrimSpace(p)
	p = strings.TrimRight(p, "/")
	p = strings.TrimSuffix(p, ".git")
	p = strings.TrimRight(p, "/")
	return p
}
